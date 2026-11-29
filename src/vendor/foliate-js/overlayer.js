const createSVGElement = tag =>
    document.createElementNS('http://www.w3.org/2000/svg', tag)

// TSUZURI PATCH (11): draw from text-node rects only. A range's getClientRects() also
// returns the border box of every element it fully contains, so a passage spanning a
// whole <p> painted a bar over that paragraph's entire column box (empty area included).
// The one element kept is an inline-sized image (gaiji <img>/<svg>) fully in the range;
// block or large illustrations stay unpainted.
// Text inside inserted English (`.tsuzuri-en`, docs/translation.md) is never painted or hit.
const inEnglish = n => !!n.parentElement?.closest?.('.tsuzuri-en')
const isImage = n => n.localName === 'img' || n.localName === 'svg'
const inlineImage = (doc, el) => {
    const style = doc.defaultView.getComputedStyle(el)
    if (style.display === 'block') return false
    const { width, height } = el.getBoundingClientRect()
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5
    return Math.min(width, height) <= line * 2
}
const textRects = range => {
    const root = range.commonAncestorContainer
    if (root?.nodeType !== 1) return root && inEnglish(root) ? [] : range.getClientRects()
    const doc = root.ownerDocument
    const walker = doc.createTreeWalker(root, 5 /* NodeFilter.SHOW_ELEMENT | SHOW_TEXT */)
    const r = doc.createRange()
    const out = []
    // Seed at the start text node; stopping past the end is an early exit only
    // (intersectsNode is the filter).
    const s = range.startContainer
    for (let n = s.nodeType === 3 ? (walker.currentNode = s) : walker.nextNode(); n; n = walker.nextNode()) {
        if (range.comparePoint(n, 0) > 0) break
        const el = n.nodeType === 1
        if (el && !isImage(n)) continue
        if (!range.intersectsNode(n) || inEnglish(n)) continue
        if (el) {
            if (inlineImage(doc, n)) out.push(...n.getClientRects())
            continue
        }
        r.selectNodeContents(n)
        if (n === range.startContainer) r.setStart(n, range.startOffset)
        if (n === range.endContainer) r.setEnd(n, range.endOffset)
        out.push(...r.getClientRects())
    }
    return out
}

export class Overlayer {
    #svg = createSVGElement('svg')
    #map = new Map()
    constructor() {
        Object.assign(this.#svg.style, {
            position: 'absolute', top: '0', left: '0',
            width: '100%', height: '100%',
            pointerEvents: 'none',
        })
    }
    get element() {
        return this.#svg
    }
    add(key, range, draw, options) {
        if (this.#map.has(key)) this.remove(key)
        if (typeof range === 'function') range = range(this.#svg.getRootNode())
        const rects = textRects(range) // TSUZURI PATCH (11)
        const element = draw(rects, options)
        this.#svg.append(element)
        this.#map.set(key, { range, draw, options, element, rects })
    }
    remove(key) {
        if (!this.#map.has(key)) return
        // TSUZURI PATCH (10): the element may be null or detached mid-sweep
        const el = this.#map.get(key).element
        if (el?.parentNode === this.#svg) this.#svg.removeChild(el)
        this.#map.delete(key)
    }
    // TSUZURI PATCH (10): redraw in chunks of 24 (a sync redraw of ~1,000 highlights
    // was a 160-375ms long task). Every element is detached up front so no stale box
    // stays painted; entries redraw in insertion order (the app inserts nearest-first,
    // so the visible page lands in the first chunk). A newer redraw/dispose abandons
    // the sweep; entries replaced or removed mid-sweep are skipped.
    #gen = 0
    redraw() {
        const gen = ++this.#gen
        for (const obj of this.#map.values()) {
            if (obj.element?.parentNode === this.#svg) this.#svg.removeChild(obj.element)
            obj.element = null
        }
        const entries = [...this.#map]
        const step = start => {
            if (gen !== this.#gen) return
            for (const [key, obj] of entries.slice(start, start + 24)) {
                if (this.#map.get(key) !== obj) continue
                const rects = textRects(obj.range) // TSUZURI PATCH (11)
                obj.element = obj.draw(rects, obj.options)
                obj.rects = rects
                this.#svg.append(obj.element)
            }
            if (start + 24 < entries.length) setTimeout(() => step(start + 24), 0)
        }
        step(0)
    }
    dispose() {
        this.#gen++
    }
    hitTest({ x, y }) {
        const arr = Array.from(this.#map.entries())
        // loop in reverse to hit more recently added items first
        for (let i = arr.length - 1; i >= 0; i--) {
            const [key, obj] = arr[i]
            if (!obj.element) continue // TSUZURI PATCH (10): not yet redrawn
            for (const { left, top, right, bottom } of obj.rects)
                if (top <= y && left <= x && bottom > y && right > x)
                    return [key, obj.range]
        }
        return []
    }
    static underline(rects, options = {}) {
        const { color = 'red', width: strokeWidth = 2, writingMode } = options
        const g = createSVGElement('g')
        g.setAttribute('fill', color)
        if (writingMode === 'vertical-rl' || writingMode === 'vertical-lr')
            for (const { right, top, height } of rects) {
                const el = createSVGElement('rect')
                el.setAttribute('x', right - strokeWidth)
                el.setAttribute('y', top)
                el.setAttribute('height', height)
                el.setAttribute('width', strokeWidth)
                g.append(el)
            }
        else for (const { left, bottom, width } of rects) {
            const el = createSVGElement('rect')
            el.setAttribute('x', left)
            el.setAttribute('y', bottom - strokeWidth)
            el.setAttribute('height', strokeWidth)
            el.setAttribute('width', width)
            g.append(el)
        }
        return g
    }
    static strikethrough(rects, options = {}) {
        const { color = 'red', width: strokeWidth = 2, writingMode } = options
        const g = createSVGElement('g')
        g.setAttribute('fill', color)
        if (writingMode === 'vertical-rl' || writingMode === 'vertical-lr')
            for (const { right, left, top, height } of rects) {
                const el = createSVGElement('rect')
                el.setAttribute('x', (right + left) / 2)
                el.setAttribute('y', top)
                el.setAttribute('height', height)
                el.setAttribute('width', strokeWidth)
                g.append(el)
            }
        else for (const { left, top, bottom, width } of rects) {
            const el = createSVGElement('rect')
            el.setAttribute('x', left)
            el.setAttribute('y', (top + bottom) / 2)
            el.setAttribute('height', strokeWidth)
            el.setAttribute('width', width)
            g.append(el)
        }
        return g
    }
    static squiggly(rects, options = {}) {
        const { color = 'red', width: strokeWidth = 2, writingMode } = options
        const g = createSVGElement('g')
        g.setAttribute('fill', 'none')
        g.setAttribute('stroke', color)
        g.setAttribute('stroke-width', strokeWidth)
        const block = strokeWidth * 1.5
        if (writingMode === 'vertical-rl' || writingMode === 'vertical-lr')
            for (const { right, top, height } of rects) {
                const el = createSVGElement('path')
                const n = Math.round(height / block / 1.5)
                const inline = height / n
                const ls = Array.from({ length: n },
                    (_, i) => `l${i % 2 ? -block : block} ${inline}`).join('')
                el.setAttribute('d', `M${right} ${top}${ls}`)
                g.append(el)
            }
        else for (const { left, bottom, width } of rects) {
            const el = createSVGElement('path')
            const n = Math.round(width / block / 1.5)
            const inline = width / n
            const ls = Array.from({ length: n },
                (_, i) => `l${inline} ${i % 2 ? block : -block}`).join('')
            el.setAttribute('d', `M${left} ${bottom}${ls}`)
            g.append(el)
        }
        return g
    }
    static highlight(rects, options = {}) {
        const { color = 'red' } = options
        const g = createSVGElement('g')
        g.setAttribute('fill', color)
        g.style.opacity = 'var(--overlayer-highlight-opacity, .3)'
        g.style.mixBlendMode = 'var(--overlayer-highlight-blend-mode, normal)'
        for (const { left, top, height, width } of rects) {
            const el = createSVGElement('rect')
            el.setAttribute('x', left)
            el.setAttribute('y', top)
            el.setAttribute('height', height)
            el.setAttribute('width', width)
            g.append(el)
        }
        return g
    }
    static outline(rects, options = {}) {
        const { color = 'red', width: strokeWidth = 3, radius = 3 } = options
        const g = createSVGElement('g')
        g.setAttribute('fill', 'none')
        g.setAttribute('stroke', color)
        g.setAttribute('stroke-width', strokeWidth)
        for (const { left, top, height, width } of rects) {
            const el = createSVGElement('rect')
            el.setAttribute('x', left)
            el.setAttribute('y', top)
            el.setAttribute('height', height)
            el.setAttribute('width', width)
            el.setAttribute('rx', radius)
            g.append(el)
        }
        return g
    }
    // make an exact copy of an image in the overlay
    // one can then apply filters to the entire element, without affecting them;
    // it's a bit silly and probably better to just invert images twice
    // (though the color will be off in that case if you do heu-rotate)
    static copyImage([rect], options = {}) {
        const { src } = options
        const image = createSVGElement('image')
        const { left, top, height, width } = rect
        image.setAttribute('href', src)
        image.setAttribute('x', left)
        image.setAttribute('y', top)
        image.setAttribute('height', height)
        image.setAttribute('width', width)
        return image
    }
}

