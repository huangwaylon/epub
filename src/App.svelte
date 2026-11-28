<script lang="ts">
  import { onMount } from 'svelte'
  import { nav, openShelf, loadReader, warmReader, rememberRouteForReload } from './stores/nav.svelte'
  import Shelf from './lib/library/Shelf.svelte'
  import ToastHost from './lib/components/ToastHost.svelte'
  import LoadingScreen from './lib/components/LoadingScreen.svelte'
  import StateMessage from './lib/components/StateMessage.svelte'
  import { library } from './stores/library.svelte'

  // Lazy chunk so the Shelf cold-starts without foliate; warmed after mount and on cover press.
  const readerPromise = $derived(nav.route.name === 'reader' ? loadReader() : null)

  const pendingTitle = $derived(
    nav.route.name === 'reader' ? library.books.find((b) => b.id === (nav.route as { bookId: string }).bookId)?.title : undefined,
  )

  // A chunk fetch that hangs (captive portal, flaky network) gets the same way out as one
  // that fails.
  let slow = $state(false)
  $effect(() => {
    slow = false
    const p = readerPromise
    if (!p) return
    const t = setTimeout(() => (slow = true), 10_000)
    const done = () => clearTimeout(t)
    p.then(done, done)
    return () => clearTimeout(t)
  })

  /** Full reload: WebKit can replay a failed module fetch, and a stale post-deploy chunk
   *  name only resolves with fresh HTML. */
  function retryReader() {
    rememberRouteForReload()
    location.reload()
  }

  onMount(() => {
    const warm = () =>
      'requestIdleCallback' in window ? requestIdleCallback(warmReader, { timeout: 2000 }) : warmReader()
    const t = setTimeout(warm, 1500)
    return () => clearTimeout(t)
  })
</script>

{#if nav.route.name === 'reader'}
  {#key nav.route.bookId}
    {#await readerPromise}
      {#if slow}
        {@render chunkFailed()}
      {:else}
        <LoadingScreen title={pendingTitle} onback={openShelf} />
      {/if}
    {:then Reader}
      {#if Reader}<Reader bookId={nav.route.bookId} />{/if}
    {:catch}
      {@render chunkFailed()}
    {/await}
  {/key}
{:else}
  <Shelf />
{/if}

<ToastHost />

{#snippet chunkFailed()}
  <div class="chunk-state">
    <StateMessage
      icon="book"
      title="Couldn’t load the reader"
      body="Check your connection and try again."
      primary={{ label: 'Try again', run: retryReader }}
      secondary={{ label: 'Back to library', run: openShelf }}
    />
  </div>
{/snippet}

<style>
  .chunk-state {
    position: fixed;
    inset: 0;
    height: var(--app-height, 100dvh);
    z-index: var(--z-overlay);
    display: grid;
    place-content: center;
    background: var(--paper);
  }
</style>
