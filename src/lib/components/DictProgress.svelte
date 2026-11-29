<script lang="ts">
  import { dict, dictPhase } from '../../stores/dict.svelte'
  import { downloadAndCacheDictionary } from '../../services/jp/dictdb'

  // Every dictionary download phase. compact: stacked, for the dictionary card; otherwise a
  // settings row. ondownload replaces the default download-and-cache.
  let { compact = false, ondownload }: { compact?: boolean; ondownload?: () => void } = $props()

  const COPY = {
    checking: 'Checking…', missing: 'Dictionary not installed', downloading: 'Downloading…',
    retrying: 'Waiting to resume download…', preparing: 'Preparing for offline use…',
    ready: 'Installed · works offline', unavailable: 'Storage unavailable',
  }
  const phase = $derived(dictPhase())
  const pct = $derived(Math.round(dict.progress * 100))
  // Failures show via dict.error.
  const download = () => (ondownload ? ondownload() : void downloadAndCacheDictionary('en').catch(() => {}))
</script>

<div class={compact ? 'stack' : 'settings-row'}>
  <span class="status" aria-live="polite">
    {#if phase === 'preparing'}<span class="spinner" style="--spinner-size:14px"></span>{/if}
    {COPY[phase]}{phase === 'downloading' ? ` ${pct}%` : ''}
  </span>
  {#if phase === 'missing'}
    <button class="btn btn-primary dl-btn" onclick={download}>{compact ? 'Download dictionary' : 'Download'}</button>
  {:else if phase === 'unavailable'}
    <button class="btn btn-tinted dl-btn" onclick={download}>Try again</button>
  {:else if phase === 'retrying'}
    <button class="btn btn-tinted" onclick={download}>Retry now</button>
  {/if}
</div>
{#if phase === 'downloading' || phase === 'retrying'}
  <div class="meter"><div style="width:{pct}%"></div></div>
{/if}
{#if dict.error}<p class="settings-hint" class:err={phase !== 'retrying'}>{dict.error}</p>
{:else if compact && phase === 'missing'}<p class="settings-hint">One-time download · works offline</p>{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
  }
  .err { color: var(--danger); }
</style>
