<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  // Drag arms past an 8px (touch) / 4px (mouse) dead-zone and seeks on release; a tap only flashes.
  let {
    fraction = 0,
    sectionLabel = '',
    labelAt,
    onseek,
    onstep,
    rtl = false,
  }: {
    fraction?: number
    sectionLabel?: string
    /** Right-to-left page progression (縦書き): the start of the book is at the right. */
    rtl?: boolean
    /** Chapter title at a book fraction, shown in the drag bubble. */
    labelAt?: (frac: number) => string
    onseek?: (frac: number) => void
    /** Up/Down: one page forward (1) or back (-1), so the value follows the key (ARIA). */
    onstep?: (dir: 1 | -1, e: KeyboardEvent) => void
  } = $props()

  let track = $state<HTMLDivElement>()
  let scrubbing = $state(false)
  let flashing = $state(false)
  let previewFraction = $state(0)
  /** Released, the seek not landed yet: keep the preview until `fraction` moves (no snap-back). */
  let pending = $state(false)

  let armed = false
  let startX = 0
  let armThreshold = 8
  let flashTimer: number | undefined
  let pendingTimer: number | undefined

  const previewing = $derived(scrubbing || pending)
  const shown = $derived(previewing ? previewFraction : fraction)
  const pct = $derived(Math.round(shown * 100))
  // Caption, bubble and aria share one source: the preview while dragging, else the current spot.
  const label = $derived(previewing && labelAt ? labelAt(shown) : sectionLabel)

  $effect(() => {
    void fraction // the seek landed (or anything else moved the page)
    untrack(() => endPending())
  })
  function endPending() {
    clearTimeout(pendingTimer)
    pending = false
  }

  function fractionFromX(clientX: number): number {
    const r = track?.getBoundingClientRect()
    if (!r || r.width === 0) return fraction
    return Math.max(0, Math.min(1, (rtl ? r.right - clientX : clientX - r.left) / r.width))
  }

  function onPointerDown(e: PointerEvent) {
    if (!e.isPrimary) return
    // Don't reach the bar's chrome-dismiss handler.
    e.stopPropagation()
    armed = true
    startX = e.clientX
    armThreshold = e.pointerType === 'mouse' ? 4 : 8
    previewFraction = shown // a seek still landing: from its target
    if (flashTimer) {
      clearTimeout(flashTimer)
      flashing = false
    }
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    } catch {
      /* capture is best-effort */
    }
  }

  function onPointerMove(e: PointerEvent) {
    if (!armed) return
    if (!scrubbing && Math.abs(e.clientX - startX) < armThreshold) return
    scrubbing = true
    previewFraction = fractionFromX(e.clientX)
  }

  function onPointerUp(e: PointerEvent) {
    if (!armed) return
    armed = false
    try {
      ;(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId)
    } catch {
      /* nothing captured */
    }
    if (scrubbing) {
      scrubbing = false
      previewFraction = fractionFromX(e.clientX)
      pending = true
      clearTimeout(pendingTimer)
      pendingTimer = window.setTimeout(endPending, 1500) // a seek that moves nothing
      onseek?.(previewFraction)
    } else {
      flashing = true
      flashTimer = window.setTimeout(() => (flashing = false), 650)
    }
  }

  function onPointerCancel() {
    armed = false
    scrubbing = false
  }

  // Hiding the chrome unmounts the scrubber while a flash timer may be pending.
  onDestroy(() => {
    clearTimeout(flashTimer)
    clearTimeout(pendingTimer)
  })

  // Up/Down step one page; Home/End jump. Left/Right bubble to the reader's goLeft/goRight,
  // which already match the mirrored rtl track (ARIA: Left/Right swap in RTL). PageUp/PageDown bubble too.
  const STEP: Record<string, 1 | -1> = { ArrowUp: 1, ArrowDown: -1 }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Home' || e.key === 'End') onseek?.(e.key === 'Home' ? 0 : 1)
    const dir = STEP[e.key]
    if (!dir || !onstep || e.metaKey || e.ctrlKey || e.altKey) return
    e.preventDefault()
    e.stopPropagation()
    onstep(dir, e)
  }
</script>

<!-- Stops the synthesized click reaching the bar's dismiss handler; .hit is the control. -->
<div class="scrubber" class:active={scrubbing} role="presentation" onclick={(e) => e.stopPropagation()}>
  <div class="lane" dir={rtl ? 'rtl' : 'ltr'}>
    <div bind:this={track} class="track meter">
      <div class:live={previewing} style="width:{shown * 100}%"></div>
    </div>
    <div class="thumb" class:show={scrubbing || flashing} style="inset-inline-start:{shown * 100}%"></div>
    {#if scrubbing}
      <div class="bubble" style="--x:{shown};--dir:{rtl ? 1 : -1}">
        {#if label}<span class="chap" lang="ja" dir="auto">{label}</span>{/if}
        <span class="bpct">{pct}%</span>
      </div>
    {/if}
    <div
      class="hit"
      role="slider"
      tabindex="0"
      aria-label="Reading position"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={label ? `${label}, ${pct}%` : `${pct}%`}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerCancel}
      onkeydown={onKeyDown}
    ></div>
  </div>
  <div class="ptext">
    {#if label}<span class="sec" lang="ja">{label}</span>{/if}
    <span class="pct">{pct}%</span>
  </div>
</div>

<style>
  .scrubber {
    flex: 1;
    min-width: 0; /* the chapter caption ellipsizes; it must not widen the track */
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    padding: var(--sp-1) var(--sp-2) 2px;
    touch-action: none; /* we own the horizontal drag */
  }
  .lane {
    position: relative;
    height: 4px;
  }
  .track {
    position: absolute;
    inset: 0;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .scrubber.active .track {
    transform: scaleY(1.6);
  }
  .track .live {
    transition: none;
  }

  .thumb {
    position: absolute;
    top: 50%;
    width: 14px;
    height: 14px;
    margin-inline-start: -7px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow:
      0 0 0 2px var(--paper-raised),
      var(--shadow-1);
    opacity: 0;
    transform: translateY(-50%) scale(0.6);
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out),
      inset-inline-start var(--dur-base) var(--ease-out);
    pointer-events: none;
  }
  .thumb.show {
    opacity: 1;
    transform: translateY(-50%) scale(1);
  }
  .scrubber.active .thumb {
    transition:
      opacity var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out);
  }
  @media (hover: hover) and (pointer: fine) {
    .scrubber:hover .thumb {
      opacity: 1;
      transform: translateY(-50%) scale(0.75);
    }
  }

  .bubble {
    position: absolute;
    bottom: 100%;
    margin-bottom: var(--sp-5);
    /* Pinned at the thumb, slid back across itself so it stays inside the lane. */
    inset-inline-start: clamp(0px, calc(var(--x) * 100%), 100%);
    translate: calc(var(--x) * var(--dir) * 100%) 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    max-width: min(320px, 70vw);
    padding: var(--sp-2) var(--sp-3);
    border-radius: var(--r-md);
    color: var(--ink);
    background: var(--paper-raised);
    box-shadow: var(--glass-edge), var(--shadow-2);
    pointer-events: none;
    white-space: nowrap;
    animation: t-pop var(--dur-fast) var(--ease-out);
  }
  .chap {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--fs-footnote);
    font-weight: 600;
    color: var(--ink-soft);
  }
  .bpct {
    font-size: var(--fs-callout);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .hit {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: var(--tap);
    transform: translateY(-50%);
    cursor: pointer;
  }
  .hit:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
    border-radius: var(--r-xs);
  }

  .ptext {
    display: flex;
    justify-content: space-between;
    gap: var(--sp-3);
    font-size: var(--fs-caption);
    line-height: 16px;
    color: var(--ink-soft);
  }
  .sec {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .pct {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
</style>
