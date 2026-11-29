<script lang="ts">
  import { onMount } from 'svelte'
  import { settings, updateSettings } from '../../stores/settings.svelte'
  import { storageStatus, formatBytes, type StorageStatus } from '../../services/storage/persist'
  import { getDb } from '../../services/jp/dictdb'
  import { dictPhase } from '../../stores/dict.svelte'
  import { THEME_OPTIONS } from '../util/themeOptions'
  import { tapVerb } from '../util/tapVerb'
  import Segmented from '../components/Segmented.svelte'
  import Icon from '../components/Icon.svelte'
  import DictProgress from '../components/DictProgress.svelte'

  onMount(() => void getDb().catch(() => {})) // initialises the dict store

  let status = $state<StorageStatus | null>(null)
  // Re-read once a dictionary download finishes in this sheet (it adds tens of MB).
  const dictReady = $derived(dictPhase() === 'ready')
  $effect(() => {
    void dictReady
    let live = true
    void storageStatus().then((s) => live && (status = s))
    return () => (live = false)
  })
</script>

<div class="settings-stack">
  <section class="settings-section">
    <h3 class="settings-h">Japanese dictionary</h3>
    <DictProgress />
    <p class="settings-hint">
      {dictPhase() === 'ready' ? `${tapVerb()} any word in a book to look it up.` : 'One-time download · works offline.'}
      JMdict data from the 10ten project, stored on this device.
    </p>
  </section>

  <section class="settings-section">
    <h3 class="settings-h">Appearance</h3>
    <Segmented label="Theme" value={settings.theme} options={THEME_OPTIONS} onchange={(v) => updateSettings({ theme: v })} />
  </section>

  <section class="settings-section">
    <h3 class="settings-h">About</h3>
    {#if status}
      <p class="settings-hint storage">
        Storage: {formatBytes(status.usage)} used{status.quota ? ` of ${formatBytes(status.quota)}` : ''}{status.persisted
          ? ' · persistent'
          : ''}
      </p>
    {/if}
    <details class="about">
      <summary class="settings-row">
        <span>Tsuzuri <span class="version">{__APP_VERSION__}</span></span>
        <span class="chev"><Icon name="chevron-down" size="sm" /></span>
      </summary>
      <p class="settings-hint">
        A paginated reader for Japanese books. Rendering by
        <a href="https://github.com/johnfactotum/foliate-js" target="_blank" rel="noreferrer">foliate-js</a>;
        dictionary by the
        <a href="https://github.com/birchill/10ten-ja-reader" target="_blank" rel="noreferrer">10ten</a>
        project (JMdict / CC BY-SA); segmentation by kuromoji. Licensed GPL-3.0.
      </p>
    </details>
  </section>
</div>

<style>
  .storage {
    font-variant-numeric: tabular-nums;
  }
  .about summary {
    list-style: none;
    cursor: pointer;
  }
  .about summary::-webkit-details-marker {
    display: none;
  }
  .version {
    margin-inline-start: var(--sp-1);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    color: var(--ink-faint);
    font-variant-numeric: tabular-nums;
  }
  .chev {
    display: grid;
    color: var(--ink-faint);
    transition: transform var(--dur-base) var(--ease-out);
  }
  .about[open] .chev {
    transform: rotate(180deg);
  }
  .about a {
    color: var(--accent);
  }
</style>
