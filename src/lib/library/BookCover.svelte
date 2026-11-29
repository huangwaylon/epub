<script lang="ts">
  import type { BookMeta } from '../../services/types'

  /** `src` (a bundled book's catalog thumbnail) is used as-is instead of the cover blob. */
  let { book, src }: { book: Pick<BookMeta, 'id' | 'title' | 'author' | 'cover'>; src?: string } = $props()

  let url = $state<string | undefined>()
  $effect(() => {
    if (src) {
      url = src
      return
    }
    if (book.cover) {
      const u = URL.createObjectURL(book.cover)
      url = u
      return () => URL.revokeObjectURL(u)
    }
    url = undefined
  })

  // Stable placeholder hue from the id.
  const hue = $derived(
    [...book.id].slice(0, 6).reduce((a, c) => a + c.charCodeAt(0), 0) % 360,
  )
</script>

{#if url}
  <!-- An unloadable cover (a failed thumbnail fetch, a corrupt image) falls back to the placeholder. -->
  <img class="cover" src={url} alt="" loading="lazy" decoding="async" onerror={() => (url = undefined)} />
{:else}
  <div class="cover placeholder" style="--h:{hue}">
    <div class="spine"></div>
    <div class="ptitle" lang="ja">{book.title}</div>
    {#if book.author}<div class="pauthor" lang="ja">{book.author}</div>{/if}
  </div>
{/if}

<style>
  .cover {
    width: 100%;
    aspect-ratio: 2 / 3;
    object-fit: cover;
    border-radius: var(--r-sm);
    background: var(--paper-raised);
    box-shadow: var(--shadow-1);
    display: block;
  }
  .placeholder {
    position: relative;
    overflow: hidden;
    padding: var(--sp-3) var(--sp-3) var(--sp-3) var(--sp-5);
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    background: linear-gradient(150deg, hsl(var(--h) 38% 92%), hsl(var(--h) 30% 82%));
    color: hsl(var(--h) 45% 24%);
  }
  :global([data-theme='dark']) .placeholder {
    background: linear-gradient(150deg, hsl(var(--h) 22% 26%), hsl(var(--h) 24% 18%));
    color: hsl(var(--h) 30% 84%);
  }
  .spine {
    position: absolute;
    inset: 0 auto 0 0;
    width: 6px;
    background: hsl(var(--h) 45% 40% / 0.55);
  }
  .ptitle {
    font-family: var(--font-serif);
    font-weight: 600;
    font-size: var(--fs-body);
    line-height: var(--lh-tight);
    display: -webkit-box;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .pauthor {
    margin-top: auto;
    font-size: var(--fs-caption);
    opacity: 0.8;
  }
</style>
