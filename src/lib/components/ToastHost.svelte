<script lang="ts">
  import { pwa } from '../../stores/pwa.svelte'
  import { toast, actOnToast, dismissToast } from '../../stores/toast.svelte'
  import Toast from './Toast.svelte'

  // "Ready offline" auto-dismisses; the update prompt waits for the user.
  $effect(() => {
    if (!pwa.offlineReady) return
    const t = setTimeout(() => (pwa.offlineReady = false), 4000)
    return () => clearTimeout(t)
  })
</script>

<!-- App messages win over the update prompt, which reappears once they clear. -->
{#if toast.current}
  {#key toast.current.id}
    <Toast
      message={toast.current.message}
      actionLabel={toast.current.action?.label}
      onaction={actOnToast}
      ondismiss={toast.current.action ? dismissToast : undefined}
    />
  {/key}
{:else if pwa.needRefresh}
  <Toast
    message="A new version is ready."
    actionLabel="Refresh"
    onaction={() => pwa.update()}
    ondismiss={() => (pwa.needRefresh = false)}
  />
{:else if pwa.offlineReady}
  <Toast message="Ready to read offline." ondismiss={() => (pwa.offlineReady = false)} />
{/if}
