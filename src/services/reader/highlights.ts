/**
 * Highlight painting: the render truth (`#highlights`, CFIs) and the section sweeps that
 * paint it through foliate's overlayer. Records live in the `annotations` store; this only
 * decides what is drawn, and when. English is never painted (TSUZURI PATCH 11).
 */
import { nearestFirst } from '../cfi'
import type { FoliateView } from './types'

const HIGHLIGHT_DRAW_CHUNK = 24 // highlights drawn per task in a section sweep

export class HighlightPainter {
  #view: FoliateView
  #lastCFI: () => string
  #highlights = new Set<string>()
  /** Highlight CFI → spine index, so a section draw only touches its own highlights. */
  #index = new Map<string, number>()
  #gen = 0 // a newer sweep (or `cancel`) abandons the one in flight
  #timer: number | undefined

  /** `lastCFI`: the reading position, for the nearest-first order. */
  constructor(view: FoliateView, lastCFI: () => string) {
    this.#view = view
    this.#lastCFI = lastCFI
  }

  async add(cfi: string): Promise<void> {
    this.#highlights.add(cfi)
    this.#indexFor(cfi)
    await this.#view.addAnnotation({ value: cfi })
  }

  async remove(cfi: string): Promise<void> {
    this.#highlights.delete(cfi)
    this.#index.delete(cfi)
    await this.#view.deleteAnnotation({ value: cfi })
  }

  /** Replace the set. Call before `open()`: each section then draws its own share on
   *  `create-overlay`. After open it redraws only the loaded section(s). */
  set(cfis: Iterable<string>): void {
    this.#highlights = new Set(cfis)
    this.#index.clear()
    const loaded = this.loadedIndices()
    if (loaded.size) this.drawSections(loaded)
  }

  cancel(): void {
    this.#gen++
    clearTimeout(this.#timer)
  }

  loadedIndices(): Set<number> {
    let contents: { index?: number }[] = []
    try {
      contents = this.#view.renderer?.getContents?.() ?? []
    } catch {
      /* renderer not ready */
    }
    return new Set(contents.map((c) => c.index).filter((i): i is number => typeof i === 'number'))
  }

  /** Draw the given sections' highlights nearest-first around `lastCFI`, in chunks that
   *  yield between tasks (each draw re-anchors and measures a Range). */
  drawSections(indices: Set<number>): void {
    this.cancel()
    const gen = this.#gen
    let cfis = [...this.#highlights].filter((cfi) => indices.has(this.#indexFor(cfi) ?? -1))
    if (!cfis.length) return
    const at = this.#lastCFI()
    if (at && cfis.length > HIGHLIGHT_DRAW_CHUNK) cfis = nearestFirst(cfis, at)
    const drawChunk = (from: number) => {
      if (gen !== this.#gen) return
      const to = Math.min(from + HIGHLIGHT_DRAW_CHUNK, cfis.length)
      for (let i = from; i < to; i++) void this.#view.addAnnotation({ value: cfis[i] }).catch(() => {})
      if (to < cfis.length) this.#timer = window.setTimeout(() => drawChunk(to), 0)
    }
    drawChunk(0)
  }

  #indexFor(cfi: string): number | undefined {
    let idx = this.#index.get(cfi)
    if (idx !== undefined) return idx
    try {
      if ((idx = this.#view.resolveCFI(cfi)?.index) !== undefined) this.#index.set(cfi, idx)
    } catch {
      /* unresolvable */
    }
    return idx
  }
}
