<script lang="ts">
  import { placeNearWord } from '../util/anchoredPosition'
  import Icon from '../components/Icon.svelte'

  let {
    open = false,
    rect = { left: 0, top: 0, width: 0, height: 0 },
    vertical = false,
    canHighlight = true,
    onHighlight,
    onCopy,
  }: {
    open?: boolean
    rect?: { left: number; top: number; width: number; height: number }
    /** 縦書き: sit beside the selected columns, not over them. */
    vertical?: boolean
    /** False for a selection wholly inside English (nothing to anchor a highlight to). */
    canHighlight?: boolean
    onHighlight?: () => void
    onCopy?: () => void
  } = $props()

  const coarse = matchMedia('(pointer: coarse)').matches // touch: below, under iOS's edit menu (unverified)

  let bar = $state<HTMLDivElement>()
  // Placed in the mounting flush (before paint), so it never shows a frame at 0,0.
  let pos = $state<{ left: number; top: number } | null>(null)
  $effect(() => {
    if (!open) {
      pos = null
      return
    }
    if (!bar) return
    const r = rect
    const anchor = { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height }
    pos = placeNearWord(anchor, bar.offsetWidth, bar.offsetHeight, vertical, { gap: 12, prefer: coarse && !vertical ? 'after' : undefined })
  })
</script>

{#if open}
  <div bind:this={bar} class="toolbar" style="left:{pos?.left ?? 0}px; top:{pos?.top ?? 0}px;{pos ? '' : ' visibility:hidden'}" role="toolbar" aria-label="Selection actions">
    {#if canHighlight}
      <button class="act" onclick={onHighlight}>
        <span class="hl-swatch filled"></span>
        Highlight
      </button>
      <span class="sep"></span>
    {/if}
    <button class="icon-btn" aria-label="Copy" onclick={onCopy}><Icon name="copy" size="sm" /></button>
  </div>
{/if}

<style>
  .toolbar {
    position: fixed;
    z-index: var(--z-popup);
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-full);
    background: var(--paper-raised);
    box-shadow: var(--glass-edge), var(--shadow-2);
    animation: t-pop var(--dur-fast) var(--ease-out);
  }
  .act {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    height: var(--control-h);
    padding: 0 var(--sp-4) 0 var(--sp-3);
    border-radius: var(--r-full);
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--ink);
  }
  .act:active {
    background: var(--control-track);
  }
  .sep {
    width: 1px;
    height: 24px;
    background: var(--line-strong);
  }
</style>
