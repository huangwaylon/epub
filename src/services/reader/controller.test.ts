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

describe('ReaderController page direction', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** Opens a fake book whose spine direction is `spineDir`, then loads a section. */
  async function openAndLoad(spineDir: string | null, vertical: boolean) {
    const listeners = new Map<string, (e: any) => void>()
    const noop = () => {}
    const book: any = { dir: spineDir, metadata: { language: 'ja' }, resources: {} }
    const view: any = {
      style: {}, book,
      addEventListener: (type: string, fn: (e: any) => void) => listeners.set(type, fn),
      open: async () => {},
      init: async () => {},
      renderer: { getContents: () => [{}], getAttribute: () => null, setAttribute: noop, setStyles: noop },
    }
    vi.stubGlobal('document', { createElement: () => view, documentElement: { dataset: {} } })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
    vi.stubGlobal('screen', { width: 1194, height: 834 })
    const c = new mod.ReaderController({ appendChild: noop } as any, DEFAULT_SETTINGS, {})
    await c.open({} as File)
    const el: any = { getAttribute: () => null, setAttribute: noop, getElementsByTagName: () => [], classList: { contains: () => false } }
    const doc: any = {
      body: el, documentElement: el, head: null,
      querySelector: () => null, addEventListener: noop,
      defaultView: { getComputedStyle: () => ({ writingMode: vertical ? 'vertical-rl' : 'horizontal-tb' }), addEventListener: noop },
    }
    listeners.get('load')!({ detail: { doc, index: 0 } })
    return { c, book }
  }
  it('a spine without page-progression-direction turns rtl once a section is 縦書き', async () => {
    const { c, book } = await openAndLoad(null, true)
    expect(c.bookDir).toBe('rtl')
    expect(book.dir).toBe('rtl')
  })
  it('a declared-ltr spine stays ltr', async () => {
    const { c, book } = await openAndLoad('ltr', true)
    expect(c.bookDir).toBe('ltr')
    expect(book.dir).toBe('ltr')
  })
})
