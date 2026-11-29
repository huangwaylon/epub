/**
 * Page turns. foliate's own `animated` turn slides vertically for 縦書き, so it stays off:
 * each turn commits at once (the instant jump) and a WAAPI push then plays on the
 * `<foliate-view>`, the new page drifting in from the side the finger came from; an end
 * bounce at the first/last page. One turn at a time, at most one pending (latest wins);
 * none while a navigation runs (`busy`), which waits for `idle()` first.
 */
import { reducedMotion } from './styles'
import type { Side } from './gestures'

const TURN_SHIFT_PX = 28
const TURN_MS = 180
const BOUNCE_MS = 260

export interface PageTurnerDeps {
  /** The instant jump (`view.goLeft` / `view.goRight`). */
  go: (dir: Side) => Promise<void>
  /** Nowhere to turn `dir` to. */
  atEdge: (dir: Side) => boolean
  /** False once the reader is destroyed (re-checked after every await). */
  alive: () => boolean
  /** Relocates so far: a jump with none was dropped by foliate, so it isn't animated. */
  relocates: () => number
  /** A navigation is running: a turn now is dropped. */
  busy: () => boolean
}

export class PageTurner {
  #el: HTMLElement
  #d: PageTurnerDeps
  #pending: Side | null = null
  #anim: Animation | undefined
  #loop: Promise<void> = Promise.resolve()
  turning = false

  constructor(el: HTMLElement, deps: PageTurnerDeps) {
    this.#el = el
    this.#d = deps
  }

  /** Drop the pending turn and stop the animation in flight. */
  cancel(): void {
    this.#pending = null
    this.#anim?.cancel()
  }

  /** Resolves once the turn loop in flight (if any) has finished. */
  idle(): Promise<void> {
    return this.turning ? this.#loop : Promise.resolve()
  }

  turn(dir: Side): Promise<void> {
    if (this.#d.busy()) return Promise.resolve()
    if (!this.turning) return (this.#loop = this.#run(dir))
    this.#pending = dir
    return Promise.resolve()
  }

  async #run(dir: Side): Promise<void> {
    this.turning = true
    try {
      for (let next: Side | null = dir; next && this.#d.alive(); next = this.#pending) {
        this.#pending = null
        if (this.#d.atEdge(next)) {
          const px = next === 'left' ? TURN_SHIFT_PX : -TURN_SHIFT_PX
          if (!reducedMotion()) this.#animate([{ transform: 'none' }, { transform: `translateX(${px}px)` }, { transform: 'none' }], BOUNCE_MS)
          break
        }
        const seen = this.#d.relocates()
        await this.#d.go(next).catch(() => {}) // the view may be tearing down
        if (!this.#d.alive() || this.#d.relocates() === seen) continue
        const shift = (next === 'left' ? -1 : 1) * TURN_SHIFT_PX
        this.#animate(
          reducedMotion()
            ? [{ opacity: 0.55 }, { opacity: 1 }]
            : [{ transform: `translateX(${shift}px)`, opacity: 0.35 }, { transform: 'none', opacity: 1 }],
          reducedMotion() ? 120 : TURN_MS,
        )
      }
    } finally {
      this.#pending = null
      this.turning = false
    }
  }

  #animate(frames: Keyframe[], duration: number): void {
    this.#anim?.cancel()
    this.#anim = this.#el.animate?.(frames, { duration, easing: 'cubic-bezier(0, 0, .2, 1)' })
  }
}
