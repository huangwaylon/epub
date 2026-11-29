import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The store is a `.svelte.ts` rune module; outside the Svelte compiler `$state` is just an
// identity function for these tests.
vi.stubGlobal('$state', <T>(v: T) => v)

type Mod = typeof import('./toast.svelte')
let m: Mod

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  m = await import('./toast.svelte')
})
afterEach(() => {
  vi.useRealTimers()
})

describe('showUndo', () => {
  it('merges same-noun deletes; one Undo restores both', () => {
    const r1 = vi.fn()
    const r2 = vi.fn()
    const e1 = vi.fn()
    m.showUndo({ noun: 'highlight', restore: r1, onexpire: e1 })
    expect(m.toast.current?.message).toBe('Highlight deleted')
    m.showUndo({ noun: 'highlight', restore: r2 })
    expect(m.toast.current?.message).toBe('2 highlights deleted')
    m.actOnToast()
    expect(r1).toHaveBeenCalledOnce()
    expect(r2).toHaveBeenCalledOnce()
    expect(e1).not.toHaveBeenCalled()
    expect(m.toast.current).toBeNull()
  })

  it('restarts the 5 s timer on merge and runs every expiry once', () => {
    const e1 = vi.fn()
    const e2 = vi.fn()
    m.showUndo({ noun: 'book', restore: () => {}, onexpire: e1 })
    vi.advanceTimersByTime(4000)
    m.showUndo({ noun: 'book', restore: () => {}, onexpire: e2 })
    expect(m.toast.current?.message).toBe('2 books removed')
    vi.advanceTimersByTime(4000)
    expect(m.toast.current).not.toBeNull()
    vi.advanceTimersByTime(1000)
    expect(m.toast.current).toBeNull()
    expect(e1).toHaveBeenCalledOnce()
    expect(e2).toHaveBeenCalledOnce()
  })

  it('a different noun replaces the toast and the old onexpire still runs', () => {
    const e1 = vi.fn()
    const r1 = vi.fn()
    m.showUndo({ noun: 'highlight', restore: r1, onexpire: e1 })
    m.showUndo({ noun: 'bookmark', restore: () => {} })
    expect(e1).toHaveBeenCalledOnce()
    expect(m.toast.current?.message).toBe('Bookmark deleted')
    m.actOnToast()
    expect(r1).not.toHaveBeenCalled()
  })

  it('a plain toast replaces an undo toast, committing it', () => {
    const e1 = vi.fn()
    m.showUndo({ noun: 'book', restore: () => {}, onexpire: e1 })
    m.showToast({ message: 'Copied' })
    expect(e1).toHaveBeenCalledOnce()
    m.showUndo({ noun: 'book', restore: () => {} })
    expect(m.toast.current?.message).toBe('Book removed')
  })
})

describe('undoFromKeyboard', () => {
  const key = (o: Omit<Partial<KeyboardEvent>, 'target'> & { target?: unknown }) =>
    ({ key: 'z', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn(), ...o }) as unknown as KeyboardEvent

  it('Cmd/Ctrl+Z takes the live Undo', () => {
    const r = vi.fn()
    m.showUndo({ noun: 'bookmark', restore: r })
    const e = key({ metaKey: true, target: { tagName: 'DIV' } })
    expect(m.undoFromKeyboard(e)).toBe(true)
    expect(r).toHaveBeenCalledOnce()
    expect(e.preventDefault).toHaveBeenCalled()
  })

  it('ignores text fields, non-undo toasts and plain z', () => {
    const r = vi.fn()
    m.showUndo({ noun: 'bookmark', restore: r })
    expect(m.undoFromKeyboard(key({ ctrlKey: true, target: { tagName: 'INPUT' } }))).toBe(false)
    expect(m.undoFromKeyboard(key({ target: { tagName: 'DIV' } }))).toBe(false)
    expect(r).not.toHaveBeenCalled()
    m.showToast({ message: 'Update ready', action: { label: 'Refresh', run: r } })
    expect(m.undoFromKeyboard(key({ metaKey: true, target: null }))).toBe(false)
    expect(r).not.toHaveBeenCalled()
  })
})
