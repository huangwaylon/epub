import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Side } from './gestures'

let reduced = false
vi.mock('./styles', () => ({ reducedMotion: () => reduced }))
const { PageTurner } = await import('./turns')

/** A go() whose jump lands when the test says so. */
function deferredGo() {
  const calls: { dir: Side; land: (relocated?: boolean) => Promise<void> }[] = []
  let relocates = 0
  const go = (dir: Side) =>
    new Promise<void>((resolve) => {
      calls.push({
        dir,
        land: async (relocated = true) => {
          if (relocated) relocates++
          resolve()
          await flush()
        },
      })
    })
  return { calls, go, relocates: () => relocates }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function setup(over: { atEdge?: (d: Side) => boolean; alive?: () => boolean; busy?: () => boolean } = {}) {
  const g = deferredGo()
  const frames: Keyframe[][] = []
  const el = {
    animate: vi.fn((f: Keyframe[]) => (frames.push(f), { finished: Promise.resolve(), cancel: vi.fn() })),
  } as unknown as HTMLElement
  const t = new PageTurner(el, {
    go: g.go,
    atEdge: over.atEdge ?? (() => false),
    alive: over.alive ?? (() => true),
    relocates: g.relocates,
    busy: over.busy ?? (() => false),
  })
  return { t, g, frames }
}

beforeEach(() => {
  reduced = false
})

describe('PageTurner', () => {
  it('runs one turn at a time; of the turns asked for meanwhile, the latest wins', async () => {
    const { t, g } = setup()
    const p = t.turn('left')
    void t.turn('right')
    void t.turn('left')
    void t.turn('right')
    expect(g.calls.map((c) => c.dir)).toEqual(['left'])
    await g.calls[0].land()
    expect(g.calls.map((c) => c.dir)).toEqual(['left', 'right'])
    await g.calls[1].land()
    await p
    expect(g.calls.length).toBe(2)
    expect(t.turning).toBe(false)
  })

  it('bounces at the edge without jumping, and clears the pending turn', async () => {
    let edge = false
    const { t, g, frames } = setup({ atEdge: () => edge })
    const p = t.turn('left')
    void t.turn('left') // pending
    edge = true
    await g.calls[0].land()
    await p
    expect(g.calls.length).toBe(1) // the pending turn hit the edge: bounce, no go()
    expect(frames.at(-1)!.map((f) => f.transform)).toEqual(['none', 'translateX(28px)', 'none'])
    void t.turn('right')
    expect(g.calls.length).toBe(1) // still at the edge: nothing pending survived
  })

  it('does not animate a jump foliate dropped (no relocate)', async () => {
    const { t, g, frames } = setup()
    const p = t.turn('right')
    await g.calls[0].land(false)
    await p
    expect(frames).toEqual([])
  })

  it('animates a landed jump as a push from the finger side', async () => {
    const { t, g, frames } = setup()
    const p = t.turn('left')
    await g.calls[0].land()
    await p
    expect(frames).toEqual([[{ transform: 'translateX(-28px)', opacity: 0.35 }, { transform: 'none', opacity: 1 }]])
  })

  it('stops once the reader is destroyed mid-turn', async () => {
    let alive = true
    const { t, g, frames } = setup({ alive: () => alive })
    const p = t.turn('left')
    void t.turn('right')
    alive = false
    await g.calls[0].land()
    await p
    expect(g.calls.length).toBe(1)
    expect(frames).toEqual([])
  })

  it('reduced motion: opacity-only frames and no bounce', async () => {
    reduced = true
    let edge = false
    const { t, g, frames } = setup({ atEdge: () => edge })
    const p = t.turn('left')
    await g.calls[0].land()
    await p
    expect(frames).toEqual([[{ opacity: 0.55 }, { opacity: 1 }]])
    edge = true
    await t.turn('left')
    expect(frames.length).toBe(1)
  })

  it('idle() resolves only once the loop in flight (pending turn included) has finished', async () => {
    const { t, g } = setup()
    await t.idle() // nothing in flight
    void t.turn('left')
    void t.turn('right')
    let idle = false
    void t.idle().then(() => (idle = true))
    await g.calls[0].land()
    expect(idle).toBe(false)
    await g.calls[1].land()
    expect(idle).toBe(true)
  })

  it('cancel() drops the pending turn', async () => {
    const { t, g } = setup()
    const p = t.turn('left')
    void t.turn('right')
    t.cancel()
    await g.calls[0].land()
    await p
    expect(g.calls.length).toBe(1)
  })

  it('drops a turn while busy (a navigation is running)', async () => {
    let busy = true
    const { t, g } = setup({ busy: () => busy })
    await t.turn('left')
    expect(g.calls.length).toBe(0)
    expect(t.turning).toBe(false)
    busy = false
    void t.turn('left')
    expect(g.calls.length).toBe(1)
  })
})
