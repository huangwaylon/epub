import { describe, it, expect, afterEach } from 'vitest'
import { appearanceCSS, reducedMotion, type ThemeTokens } from './styles'
import { DEFAULT_SETTINGS, type ReaderSettings } from '../types'

const TOKENS: ThemeTokens = {
  ink: '#111',
  inkSoft: '#555',
  paper: '#fafafa',
  accent: '#c33',
  accentSoft: '#fcc',
  fontJpSans: 'JpSans',
  fontSerif: 'JpSerif',
  fontUi: 'UiSans',
  fontLatinSerif: 'LatinSerif',
  theme: 'light',
}
const css = (s: Partial<ReaderSettings> = {}, t: Partial<ThemeTokens> = {}) =>
  appearanceCSS({ ...DEFAULT_SETTINGS, ...s }, { ...TOKENS, ...t })

describe('appearanceCSS', () => {
  it('paints the root with --paper and keys color-scheme off the resolved palette', () => {
    expect(css()).toContain('background: #fafafa !important')
    expect(css({ theme: 'auto' }, { theme: 'dark' })).toContain('color-scheme: dark')
    expect(css({ theme: 'dark' }, { theme: '' })).toContain('color-scheme: dark')
    expect(css({ theme: 'dark' }, { theme: 'sepia' })).toContain('color-scheme: light')
  })

  it('forces the writing mode only when chosen explicitly', () => {
    // On html and body: a book that sets writing-mode on body must not override it.
    expect(css({ writingMode: 'vertical' })).toContain('html, body { writing-mode: vertical-rl !important; }')
    expect(css({ writingMode: 'horizontal' })).toContain('html, body { writing-mode: horizontal-tb !important; }')
    expect(css({ writingMode: 'auto' })).not.toMatch(/(^|\s)html(, body)? \{[^}]*writing-mode/)
  })

  it('applies font family, scale and line height', () => {
    expect(css({ fontFamily: 'sans' })).toContain('font-family: JpSans')
    expect(css({ fontFamily: 'serif' })).toContain('font-family: JpSerif')
    expect(css({ fontScale: 1.25 })).toContain('font-size: 125%')
    expect(css({ lineHeight: 2 })).toContain('line-height: 2;')
  })

  it('keeps double-tap zoom off on the content body', () => {
    expect(css()).toMatch(/body \{[^}]*touch-action: manipulation/)
  })

  it('shows English only with show-all', () => {
    expect(css({ showEnglish: false })).not.toMatch(/\.tsuzuri-en \{\s*display: block/)
    expect(css({ showEnglish: true })).toMatch(/\.tsuzuri-en \{\s*display: block/)
    expect(css()).toContain('.tsuzuri-en { display: none; }')
  })

  it('draws no border on English (a stray dash atop each column in 縦書き)', () => {
    expect(css({ showEnglish: true })).not.toContain('border-inline-start')
  })

  it('sets English in a Latin face matching the chosen family', () => {
    expect(css({ fontFamily: 'sans', showEnglish: true })).toContain('font-family: UiSans')
    expect(css({ fontFamily: 'serif', showEnglish: true })).toContain('font-family: LatinSerif')
  })

  it('justifies at zero specificity, so a book’s own centring wins', () => {
    expect(css()).toContain(':where(html) { text-align: justify; }')
    expect(css()).not.toMatch(/\bp, li[^{]*\{[^}]*text-align: justify/)
  })

  it('keeps image-only pages horizontal', () => {
    expect(css({ writingMode: 'vertical' })).toMatch(/html\[data-tsz-imageonly\][^{]*\{ writing-mode: horizontal-tb !important/)
  })

  it('zeroes wrapper margins on image-only pages, then centres the image', () => {
    const c = css()
    const reset = c.indexOf('html[data-tsz-imageonly] :is(body, body *) { margin: 0 !important; }')
    expect(reset).toBeGreaterThan(-1)
    expect(c.indexOf('html[data-tsz-imageonly] :is(img, svg) { display: block; margin: auto !important; }')).toBeGreaterThan(reset)
  })

  it('dims every image in dark, but inverts black gaiji glyphs', () => {
    const dark = css({}, { theme: 'dark' })
    expect(dark).toContain('img, svg image { filter: brightness(.7); }')
    expect(dark).toContain('img[class*="gaiji"] { filter: invert(.88); }')
    expect(css({}, { theme: 'sepia' })).not.toContain('gaiji')
  })

  it('keeps sepia English at ≥4.5:1 on paper (AA)', () => {
    const [ink, paper] = ['#4a3a29', '#f4ecd8'] // app.css sepia --ink / --paper
    const pct = Number(/color: color-mix\(in srgb, \S+ (\d+)%/.exec(css({ showEnglish: true }, { theme: 'sepia', ink, paper }))![1])
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    const mixed = rgb(ink).map((v, i) => (v * pct + rgb(paper)[i] * (100 - pct)) / 100)
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    expect((lum(rgb(paper)) + 0.05) / (lum(mixed) + 0.05)).toBeGreaterThanOrEqual(4.5)
  })

  it('marks the translated unit with a background wash (text-decoration fails in vertical columns)', () => {
    expect(css()).toMatch(/::highlight\(tz-unit\) \{ background-color: color-mix\(in srgb, #c33 14%/)
  })
})

describe('reducedMotion', () => {
  const g = globalThis as any
  const saved = g.matchMedia
  afterEach(() => {
    g.matchMedia = saved
  })
  it('follows prefers-reduced-motion, false without matchMedia', () => {
    g.matchMedia = (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' })
    expect(reducedMotion()).toBe(true)
    g.matchMedia = () => ({ matches: false })
    expect(reducedMotion()).toBe(false)
    g.matchMedia = undefined
    expect(reducedMotion()).toBe(false)
  })
})
