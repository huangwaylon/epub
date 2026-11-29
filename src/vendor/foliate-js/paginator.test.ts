// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest'

let Paginator: any, contentRoot: (doc: Document) => Element
beforeAll(async () => {
  // jsdom lacks these; the paginator touches them at construction.
  ;(globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  ;(globalThis as any).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  // @ts-ignore — vendored JS module, no type declarations
  ;({ Paginator, contentRoot } = await import('./paginator.js'))
})

// TSUZURI PATCH (4)
describe('paginator robustness', () => {
  it('a section load that throws releases the turn lock', async () => {
    const p = new Paginator()
    const load = vi.fn(() => {
      throw new Error('bad section')
    })
    p.sections = [{ load }, { load }]
    await expect(p.next()).rejects.toThrow('bad section')
    await expect(p.next()).rejects.toThrow('bad section')
    expect(load).toHaveBeenCalledTimes(2) // the second turn wasn't swallowed by #locked
  })
  it('a body-less document reads its root element', () => {
    const svg = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml')
    expect(contentRoot(svg)).toBe(svg.documentElement)
    expect(contentRoot(document)).toBe(document.body)
  })
})
