/**
 * The stylesheet injected into every content document (`renderer.setStyles`), built from
 * the reader settings and the host's theme tokens. Pure apart from `readThemeTokens` /
 * `reducedMotion`, which read the host document.
 */
import type { ReaderSettings } from '../types'
import { EN_CLASS, UNIT_HIGHLIGHT } from '../translation'

/** Host CSS custom properties the content stylesheet uses (docs/ui-and-design.md). */
export interface ThemeTokens {
  ink: string
  inkSoft: string
  paper: string
  accent: string
  accentSoft: string
  fontJpSans: string
  fontSerif: string
  fontUi: string
  fontLatinSerif: string
  /** The resolved palette (`<html data-theme>`), '' if unset. */
  theme: string
}

/** One `getComputedStyle` read of the host's tokens. */
export function readThemeTokens(): ThemeTokens {
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const tok = (name: string) => cs.getPropertyValue(name).trim()
  return {
    ink: tok('--ink'),
    inkSoft: tok('--ink-soft'),
    paper: tok('--paper'),
    accent: tok('--accent'),
    accentSoft: tok('--accent-soft'),
    fontJpSans: tok('--font-jp-sans'),
    fontSerif: tok('--font-serif'),
    fontUi: tok('--font-ui'),
    fontLatinSerif: tok('--font-latin-serif'),
    theme: root.dataset.theme ?? '',
  }
}

export function reducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** Dark: dim pictures (incl. <svg><image> covers); gaiji glyph images are black-on-clear
 *  ink, so invert them to light ink instead (dimming would leave them invisible). */
const DARK_IMAGES = 'img, svg image { filter: brightness(.7); } img[class*="gaiji"] { filter: invert(.88); }'

/** The content stylesheet for settings `s` on theme `t`. */
export function appearanceCSS(s: ReaderSettings, t: ThemeTokens): string {
  const family = s.fontFamily === 'sans' ? t.fontJpSans : t.fontSerif
  // A transparent iframe root composites over its default (white) canvas, so paint the
  // root with --paper. Key color-scheme off the resolved palette (the setting may be 'auto').
  const theme = t.theme || s.theme
  const scheme = theme === 'dark' ? 'dark' : 'light'

  // A forced mode goes on body too: a book may declare its own there (and foliate and
  // the controller read the axis from body).
  const wm = s.writingMode === 'vertical' ? 'vertical-rl' : s.writingMode === 'horizontal' ? 'horizontal-tb' : ''

  // English (docs/translation.md): hidden unless show-all is on. Set apart by face, size,
  // colour and spacing only — a border-inline-start would be a stray dash atop each
  // column in 縦書き. Logical properties only, so it reads right in either writing mode.
  const latin = s.fontFamily === 'sans' ? t.fontUi : t.fontLatinSerif
  // Softer than the Japanese, but ≥4.5:1: sepia's low-contrast ink needs a stronger mix.
  const enInk = theme === 'sepia' ? 80 : 70
  const english = `
    .${EN_CLASS} { display: none; }${s.showEnglish ? `
    .${EN_CLASS} {
      display: block;
      margin-block: 0.35em 0.9em;
      font-family: ${latin};
      font-size: 0.85em;
      font-style: normal;
      font-weight: normal;
      line-height: 1.5;
      letter-spacing: normal;
      color: color-mix(in srgb, ${t.ink} ${enInk}%, ${t.paper});
      text-indent: 0;
      text-align: start;
      text-orientation: mixed;
      -webkit-hyphens: manual;
      hyphens: manual;
    }` : ''}`

  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color: ${t.ink};
      background: ${t.paper} !important;
      color-scheme: ${scheme};
      font-size: ${Math.round(s.fontScale * 100)}%;
      -webkit-text-size-adjust: none;
    }
    ${wm ? `html, body { writing-mode: ${wm} !important; }` : ''}
    body {
      color: ${t.ink};
      background: transparent !important;
      font-family: ${family};
      -webkit-touch-callout: none;
      /* No double-tap zoom (iOS ignores user-scalable): taps and swipes bail while zoomed. */
      touch-action: manipulation;
    }
    ${english}
    /* Zero specificity: a book's own centring (.align-center wrappers) still wins. */
    :where(html) { text-align: justify; }
    body, body :is(p, div, li, dd, blockquote) { line-height: ${s.lineHeight}; }
    p { -webkit-hyphens: auto; hyphens: auto; hanging-punctuation: allow-end last; }
    [align="left"] { text-align: left; }
    [align="center"] { text-align: center; }
    [align="right"] { text-align: right; }
    a:any-link { color: ${t.accent}; }
    ::selection { background: ${t.accentSoft}; }
    /* The unit whose English the card shows: a faint accent wash (highlight text-decoration
       doesn't paint in Chromium's vertical multi-column content). */
    ::highlight(${UNIT_HIGHLIGHT}) { background-color: color-mix(in srgb, ${t.accent} 14%, transparent); }
    /* A neutral wash, so a looked-up word never reads as a saved (yellow) highlight. */
    ::highlight(tsz-lookup) { background-color: color-mix(in srgb, ${t.ink} 22%, transparent); }
    rt { font-size: .5em; line-height: 1; -webkit-user-select: none; user-select: none; }
    ruby { ruby-overhang: auto; }
    html[data-tsz-imageonly], html[data-tsz-imageonly] body { writing-mode: horizontal-tb !important; }
    /* Wrapper margins (even inline ones) plus a full-column max-height (foliate PATCH 7)
       would overflow onto a blank page; the image itself is centred by the later rule. */
    html[data-tsz-imageonly] :is(body, body *) { margin: 0 !important; }
    html[data-tsz-imageonly] :is(img, svg) { display: block; margin: auto !important; }
    ${theme === 'sepia' ? 'img, svg image { mix-blend-mode: multiply; }' : theme === 'dark' ? DARK_IMAGES : ''}
    pre { white-space: pre-wrap !important; }
  `
}
