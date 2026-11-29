<script lang="ts">
  import Icon from './Icon.svelte'

  type Action = { label: string; run: () => void }
  let {
    icon,
    title,
    body,
    primary,
    secondary,
  }: { icon: string; title: string; body: string; primary?: Action; secondary?: Action } = $props()
</script>

<!-- An honest empty/error state: what happened, and a way out. -->
<div class="state-msg" role="alert">
  <div class="art"><Icon name={icon} size={36} stroke={1.6} /></div>
  <h2>{title}</h2>
  <p>{body}</p>
  {#if primary || secondary}
    <div class="actions">
      {#if primary}<button class="btn btn-primary" onclick={primary.run}>{primary.label}</button>{/if}
      {#if secondary}<button class="btn" onclick={secondary.run}>{secondary.label}</button>{/if}
    </div>
  {/if}
</div>

<style>
  .state-msg {
    display: grid;
    justify-items: center;
    align-content: center;
    gap: var(--sp-2);
    padding: var(--sp-6);
    text-align: center;
  }
  .art {
    width: 72px;
    height: 72px;
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-2);
    border-radius: 50%;
    color: var(--ink-soft);
    background: var(--line);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-title);
    font-weight: 600;
    color: var(--ink);
  }
  p {
    margin: 0;
    max-width: 32ch;
    font-size: var(--fs-body);
    line-height: var(--lh-normal);
    color: var(--ink-soft);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
  }
</style>
