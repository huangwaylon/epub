<script lang="ts">
  import { fly } from 'svelte/transition'
  import { cubicOut } from 'svelte/easing'
  import Icon from './Icon.svelte'
  import { DUR, dur } from '../util/motion.svelte'
  import { undoFromKeyboard } from '../../stores/toast.svelte'

  let { message, actionLabel, onaction, ondismiss }: {
    message: string
    actionLabel?: string
    onaction?: () => void
    ondismiss?: () => void
  } = $props()
</script>

<div
  class="toast"
  role="status"
  aria-live="polite"
  in:fly={{ y: 24, duration: dur(DUR.slow), easing: cubicOut }}
  out:fly={{ y: 16, duration: dur(DUR.fast) }}
>
  <span class="msg">{message}</span>
  {#if actionLabel}
    <button class="btn act" onclick={onaction}>{actionLabel}</button>
  {/if}
  {#if ondismiss}
    <button class="icon-btn dismiss" onclick={ondismiss} aria-label="Dismiss">
      <Icon name="x" size="sm" />
    </button>
  {/if}
</div>

<svelte:window onkeydown={undoFromKeyboard} />

<style>
  .toast {
    position: fixed;
    inset-inline: 0;
    margin-inline: auto; /* centred: `left: 50%` would cap the fit-content width at 50vw */
    width: fit-content;
    bottom: calc(var(--safe-bottom) + var(--toast-lift, var(--sp-5)) + var(--fixed-bottom));
    z-index: var(--z-toast);
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    max-width: calc(100vw - var(--sp-8));
    min-height: var(--bar-h);
    padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-5);
    border-radius: 26px; /* a pill at one line; a rounded card at two */
    font-size: var(--fs-body);
    color: var(--ink);
    background: var(--paper-raised);
    box-shadow: var(--glass-edge), var(--shadow-2);
    will-change: transform;
    pointer-events: none; /* only the buttons take input */
  }
  .toast button {
    pointer-events: auto;
  }
  /* Above the reader's floating bottom bar while it shows (a phone sheet moves it to the top). */
  :global(html:has(.bar.bottom)) {
    --toast-lift: calc(var(--bar-h) + var(--sp-6)); /* just above the bar (≤12px off the bottom, ≤52px tall) */
  }
  :global(html:has(.scrubber.active)) .toast {
    opacity: 0; /* clear of the scrubber's drag bubble */
  }
  /* Phone bottom sheet open (Sheet's breakpoint): move to the top, clear of its actions. */
  @media (max-width: 767px), (max-height: 499px) {
    :global(html:has(.sheet)) .toast {
      top: calc(var(--safe-top) + var(--sp-3));
      bottom: auto;
    }
  }
  .msg {
    padding-inline-end: var(--sp-2);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2; /* two lines on a narrow phone rather than truncating */
    overflow: hidden;
    line-height: var(--lh-tight);
  }
  .msg:last-child {
    padding-inline-end: var(--sp-4);
  }
  .act {
    flex: none;
    padding: 0 var(--sp-4);
    white-space: nowrap;
  }
  .dismiss {
    color: var(--ink-faint);
  }
</style>
