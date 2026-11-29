<script lang="ts">
  import type { Snippet } from 'svelte'
  import { fade } from 'svelte/transition'
  import Icon from './Icon.svelte'
  import { DUR, dur, sheetMotion } from '../util/motion.svelte'

  let {
    open = $bindable(false),
    title,
    onclose,
    children,
    variant = 'sheet',
    anchor,
    titleLang,
  }: {
    open?: boolean
    title?: string
    onclose?: () => void
    children: Snippet
    /** `popover`: clear scrim (live preview); phones: half-height sheet; ≥768px: side panel under `anchor`. */
    variant?: 'sheet' | 'popover'
    anchor?: HTMLElement | null
    titleLang?: string
  } = $props()
  const titleId = $props.id()

  function close() {
    open = false
    onclose?.()
  }

  const popover = $derived(variant === 'popover')
  const maxH = $derived(`calc(var(--app-height, 100dvh) * ${popover ? 0.5 : 0.85})`)

  // aria-modal: focus moves in on open; on close it returns to the trigger only if that had a
  // focus ring. Edge-gated so the `bind:this` re-run doesn't capture the sheet.
  let sheetEl = $state<HTMLElement>()
  let restoreFocus: HTMLElement | null = null
  let wasOpen = false
  $effect(() => {
    if (open && !wasOpen) {
      const active = document.activeElement as HTMLElement | null
      restoreFocus = active?.matches(':focus-visible') ? active : null
    }
    if (open) sheetEl?.focus({ preventScroll: true })
    else if (wasOpen) {
      if (restoreFocus) restoreFocus.focus()
      else (document.activeElement as HTMLElement | null)?.blur?.()
      restoreFocus = null
    }
    wasOpen = open
  })

  // Tab / Shift-Tab wrap inside the sheet (the page behind is `inert`; this keeps focus off the browser chrome).
  function trapTab(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !sheetEl) return
    const items = [
      ...sheetEl.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, summary, [tabindex="0"]'),
    ].filter((el) => el.checkVisibility())
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    const at = document.activeElement
    if (e.shiftKey ? at === first || at === sheetEl : at === last) {
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
  }

  // Popover: under the anchor, right edges aligned; measured on open and resize only.
  let popPos = $state<{ top: number; right: number } | null>(null)
  function place() {
    if (!anchor) return (popPos = null)
    const r = anchor.getBoundingClientRect()
    popPos = { top: Math.round(r.bottom + 10), right: Math.max(12, Math.round(window.innerWidth - r.right - 4)) }
  }
  $effect(() => {
    if (!open || !popover) return
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  })
</script>

{#if open}
  <div
    class="scrim"
    class:clear={popover}
    role="presentation"
    onclick={close}
    transition:fade={{ duration: dur(popover ? 0 : DUR.base) }}
  ></div>
  <div
    bind:this={sheetEl}
    class="sheet"
    class:popover
    style="--max:{maxH};{popover && popPos ? `--pop-top:${popPos.top}px;--pop-right:${popPos.right}px` : ''}"
    role="dialog"
    aria-modal="true"
    aria-labelledby={title ? titleId : undefined}
    tabindex="-1"
    onkeydown={trapTab}
    in:sheetMotion={{ intro: true, popover }}
    out:sheetMotion={{ intro: false, popover }}
  >
    <div class="grip-wrap" role="presentation" onclick={close}>
      <div class="grip"></div>
    </div>
    {#if title}
      <header>
        <!-- Named by the heading, not an aria-label, so a Japanese title keeps its lang. -->
        <h2 id={titleId} lang={titleLang}>{title}</h2>
        <button class="icon-btn close" onclick={close} aria-label="Close">
          <Icon name="x" size="sm" />
        </button>
      </header>
    {/if}
    <div class="body">
      {@render children()}
    </div>
  </div>
{/if}

<svelte:window onkeydown={(e) => open && e.key === 'Escape' && close()} />

<style>
  .scrim {
    position: fixed;
    inset: 0 0 var(--fixed-bottom) 0;
    background: var(--scrim);
    z-index: var(--z-scrim);
  }
  .scrim.clear {
    background: transparent;
  }
  .sheet {
    position: fixed;
    inset: auto 0 var(--fixed-bottom) 0;
    z-index: var(--z-sheet);
    max-height: var(--max);
    display: flex;
    flex-direction: column;
    background: var(--paper-raised);
    border-radius: var(--r-xl) var(--r-xl) 0 0;
    box-shadow: var(--shadow-3);
    padding: 0 max(var(--sp-5), var(--safe-right)) calc(var(--safe-bottom) + var(--sp-2))
      max(var(--sp-5), var(--safe-left));
    will-change: transform; /* own layer: WebKit won't repaint the shadow blur each frame */
    overscroll-behavior: contain;
    outline: none;
  }
  .grip-wrap {
    display: flex;
    justify-content: center;
    padding: var(--sp-2) 0 var(--sp-1);
    cursor: grab;
  }
  .grip {
    width: 36px;
    height: 5px;
    border-radius: var(--r-full);
    background: var(--line-strong);
  }
  header {
    -webkit-user-select: none; /* no iOS long-press selection on chrome */
    user-select: none;
    -webkit-touch-callout: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--sp-1) 0 var(--sp-3);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-callout);
    font-weight: 600;
  }
  .close {
    /* 32px disc, 44px hit area */
    width: 32px;
    height: 32px;
    position: relative;
    background: var(--control-track);
  }
  .close::after {
    content: '';
    position: absolute;
    inset: -6px;
  }
  .body {
    overflow-y: auto;
  }

  /* iPad: centred card (after the base rules). iPhone landscape keeps the bottom sheet. */
  @media (min-width: 768px) and (min-height: 500px) {
    .sheet {
      inset: auto;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: min(480px, calc(100vw - 96px));
      max-height: min(calc(var(--app-height, 100dvh) * 0.76), 760px);
      border-radius: var(--r-xl);
      padding-bottom: var(--sp-3);
    }
    .grip-wrap {
      display: none;
    }
    header {
      padding-top: var(--sp-4);
    }
  }
  /* ≥768px wide (iPad, iPhone landscape): the popover is a side panel under the anchor. */
  @media (min-width: 768px) {
    .sheet.popover {
      inset: auto;
      top: var(--pop-top, calc(var(--safe-top) + 76px));
      right: var(--pop-right, calc(var(--safe-right) + 16px));
      transform: none;
      transform-origin: top right;
      width: 360px;
      max-height: min(calc(var(--app-height, 100dvh) - var(--pop-top, 96px) - var(--safe-bottom) - var(--bar-h) - 24px), 760px);
      border-radius: var(--r-xl);
      padding: 0 var(--sp-5) var(--sp-3);
    }
    .popover .grip-wrap {
      display: none;
    }
    .popover header {
      padding-top: var(--sp-4);
    }
  }
  @media (min-width: 768px) and (max-height: 499px) {
    /* Phone landscape: a centred bottom sheet of reading width, not a full-width strip.
       `translate`, so the slide-in's transform still composes. */
    .sheet:not(.popover) {
      left: 50%;
      right: auto;
      translate: -50% 0;
      width: min(560px, 100vw - 2 * var(--sp-8));
    }
    .sheet.popover {
      top: calc(var(--safe-top) + 8px);
      bottom: calc(var(--safe-bottom) + 8px);
      max-height: none;
    }
  }
</style>
