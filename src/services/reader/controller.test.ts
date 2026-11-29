import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { DOMParser } from '@xmldom/xmldom'
import { DEFAULT_SETTINGS } from '../types'

// The node env has no custom elements: stub foliate's view (it registers <foliate-view>).
vi.mock('../../vendor/foliate-js/view.js', () => ({}))
vi.mock('../../vendor/foliate-js/overlayer.js', () => ({ Overlayer: class {} }))

let mod: typeof import('./controller')
beforeAll(async () => {
  mod = await import('./controller')
})

const XHTML = 'http://www.w3.org/1999/xhtml'
const body = (html: string): Element =>
  new DOMParser().parseFromString(`<html xmlns="${XHTML}"><body>${html}</body></html>`, 'application/xhtml+xml')
    .getElementsByTagName('body')[0] as unknown as Element

describe('isImageOnly', () => {
  it('a lone full-page picture is image-only', () => {
    expect(mod.isImageOnly(body('<div><img src="c.jpg" width="1200" height="1600"/></div>'))).toBe(true)
    expect(mod.isImageOnly(body('<svg width="100%" height="100%" viewBox="0 0 600 800"><image href="c.jpg"/></svg>'))).toBe(true)
    expect(mod.isImageOnly(body('<p><img src="c.jpg"/></p>'))).toBe(true) // size unknown: a picture
  })
  it('a 縦書き title with a gaiji is text', () => {
    expect(mod.isImageOnly(body('<h2>第<img class="gaiji" src="g.png"/>章</h2>'))).toBe(false)
  })
  it('an ornament beside a heading is text', () => {
    expect(mod.isImageOnly(body('<img src="orn.png" width="600" height="40"/><h2>第一章</h2>'))).toBe(false)
  })
  it('a picture with only furigana, English or punctuation around it is image-only', () => {
    expect(mod.isImageOnly(body('<img src="p.jpg"/><p><ruby>　<rt>え</rt></ruby>……</p><span class="tsuzuri-en">Plate</span>'))).toBe(true)
  })
  it('only small glyph images, or none, is not image-only', () => {
    expect(mod.isImageOnly(body('<img src="g.png" width="24" height="24"/>'))).toBe(false)
    expect(mod.isImageOnly(body('<p>……</p>'))).toBe(false)
    expect(mod.isImageOnly(null)).toBe(false)
  })
})

describe('deriveBookDir', () => {
  const cases: [Parameters<typeof mod.deriveBookDir>, 'ltr' | 'rtl'][] = [
    [['auto', null, true, 'ltr'], 'rtl'], // no ppd (foliate: null), 縦書き text: upgrade
    [['auto', undefined, true, 'ltr'], 'rtl'],
    [['auto', 'ltr', true, 'ltr'], 'ltr'], // declared ltr: a vertical title page doesn't flip the book
    [['auto', 'ltr', false, 'ltr'], 'ltr'],
    [['auto', 'rtl', false, 'ltr'], 'rtl'],
    [['auto', 'ltr', false, 'rtl'], 'rtl'], // never back (a horizontal section after a vertical one)
    [['horizontal', 'rtl', true, 'rtl'], 'ltr'],
    [['vertical', 'ltr', false, 'ltr'], 'rtl'],
  ]
  it.each(cases)('%j → %s', (args, want) => expect(mod.deriveBookDir(...args)).toBe(want))
})

describe('ReaderController.applyAppearance', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('sets the stylesheet before the layout write that renders', () => {
    const calls: string[] = []
    const view: any = { style: {}, addEventListener() {} }
    vi.stubGlobal('document', { createElement: () => view, documentElement: { dataset: {} } })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
    vi.stubGlobal('screen', { width: 1194, height: 834 })
    const attrs = new Map<string, string>()
    view.renderer = {
      getAttribute: (n: string) => attrs.get(n) ?? null,
      setAttribute: (n: string, v: string) => (attrs.set(n, v), calls.push(`attr:${n}`)),
      setStyles: () => calls.push('styles'),
    }
    const c = new mod.ReaderController({ appendChild() {} } as any, DEFAULT_SETTINGS, {})
    c.applyAppearance({ ...DEFAULT_SETTINGS, fontScale: 1.2 })
    expect(calls[0]).toBe('styles')
    expect(calls.at(-1)).toBe('attr:max-inline-size')
  })
})
