<script lang="ts">
  import { annotations, highlightGroups, UNTITLED_SECTION } from '../../stores/annotations.svelte'
  import { byReadingOrder } from '../../services/cfi'
  import { HIGHLIGHT_HEX, type Annotation } from '../../services/types'
  import Icon from '../components/Icon.svelte'
  import Segmented from '../components/Segmented.svelte'
  import { settings } from '../../stores/settings.svelte'
  let {
    onnavigate,
    onremove,
  }: {
    onnavigate: (cfi: string) => void
    /** The reader removes it: a highlight must also be unpainted. */
    onremove: (a: Annotation) => void
  } = $props()

  // Opens on Bookmarks when there is nothing to show under Highlights.
  let tab = $state<'highlights' | 'bookmarks'>(annotations.bookmarks.length && !highlightGroups().length ? 'bookmarks' : 'highlights')

  const groups = $derived(highlightGroups())
  const total = $derived(groups.reduce((n, g) => n + g.items.length, 0))
  const bookmarks = $derived(byReadingOrder(annotations.bookmarks))

  /** Thousands of rows would cost a long task to open: render a page, add more on scroll. */
  const PAGE = 120
  let limit = $state(PAGE)
  /** `groups` cut to `limit` rows; a group split at the cut keeps its one header. */
  const shown = $derived.by(() => {
    const out: typeof groups = []
    let left = limit
    for (const g of groups) {
      if (left <= 0) break
      out.push(g.items.length <= left ? g : { label: g.label, items: g.items.slice(0, left) })
      left -= g.items.length
    }
    return out
  })
  function more(node: HTMLElement) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) limit += PAGE
    })
    io.observe(node)
    return () => io.disconnect()
  }
  const snippet = (a: Annotation) => a.text.replace(/\s+/g, ' ')
</script>

<div class="panel">
  <Segmented
    label="Show"
    bind:value={tab}
    options={[
      { value: 'highlights', label: 'Highlights', count: total },
      { value: 'bookmarks', label: 'Bookmarks', count: bookmarks.length },
    ]}
  />

  <div class="list">
    {#if tab === 'highlights'}
      {#if total === 0}
        <div class="empty">
          <span class="empty-icon"><Icon name="highlighter" stroke={1.6} /></span>
          <p>
            {settings.highlightLookups ? 'Words you look up appear here' : 'Save a word from its dictionary card'}; drag across
            text to highlight a passage.
          </p>
        </div>
      {:else}
        {#each shown as g (g.items[0].id)}
          <section>
            <h4 lang={g.label === UNTITLED_SECTION ? undefined : 'ja'}>{g.label}</h4>
            <ul>
              {#each g.items as a (a.id)}
                <li>
                  <button class="row" onclick={() => onnavigate(a.cfi)}>
                    <span class="mark" style="--hl:{HIGHLIGHT_HEX}"></span>
                    {#if a.headword}
                      <span class="word" lang="ja">
                        <span class="headword">{a.headword}</span>
                        {#if a.text !== a.headword}<span class="caption">{a.text}</span>{/if}
                      </span>
                    {:else}
                      <span class="text" lang="ja">{snippet(a)}</span>
                    {/if}
                  </button>
                  <button class="icon-btn del" aria-label="Delete highlight" onclick={() => onremove(a)}>
                    <Icon name="trash" size="sm" />
                  </button>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
        {#if limit < total}<div class="more" {@attach more}></div>{/if}
      {/if}
    {:else if bookmarks.length === 0}
      <div class="empty">
        <span class="empty-icon"><Icon name="bookmark" stroke={1.6} /></span>
        <p>{matchMedia('(pointer: fine)').matches ? 'Click' : 'Tap'} the bookmark button to save your place.</p>
      </div>
    {:else}
      <ul>
        {#each bookmarks as a (a.id)}
          <li>
            <button class="row" onclick={() => onnavigate(a.cfi)}>
              <span class="bm"><Icon name="bookmark" size="sm" fill /></span>
              <span class="word" lang="ja">
                <span class="text">{snippet(a)}</span>
                {#if a.sectionLabel}<span class="caption">{a.sectionLabel}</span>{/if}
              </span>
            </button>
            <button class="icon-btn del" aria-label="Delete bookmark" onclick={() => onremove(a)}>
              <Icon name="trash" size="sm" />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .list {
    padding-bottom: var(--sp-3);
  }
  section + section {
    margin-top: var(--sp-4);
  }
  h4 {
    margin: 0;
    padding: var(--sp-2) var(--sp-1) var(--sp-1);
    font-size: var(--fs-footnote);
    font-weight: 600;
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    border-bottom: 1px solid var(--line);
    content-visibility: auto;
    contain-intrinsic-size: auto var(--bar-h);
  }
  li:last-child {
    border-bottom: 0;
  }
  .row {
    flex: 1;
    min-width: 0;
    min-height: var(--bar-h);
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-1);
    text-align: start;
  }
  .mark {
    flex: none;
    width: 4px;
    align-self: stretch;
    border-radius: var(--r-full);
    background: var(--hl);
  }
  .bm {
    flex: none;
    display: grid;
    color: var(--accent);
  }
  .text {
    font-size: var(--fs-body);
    line-height: var(--lh-normal);
    color: var(--ink);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .word {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .headword {
    font-family: var(--font-serif);
    font-size: var(--fs-title);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--ink);
  }
  .caption {
    font-size: var(--fs-footnote);
    color: var(--ink-faint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    height: 1px;
  }
  .del {
    color: var(--ink-faint);
  }
  .del:active {
    color: var(--danger);
  }
  .empty {
    display: grid;
    justify-items: center;
    gap: var(--sp-3);
    padding: var(--sp-10) var(--sp-4);
    text-align: center;
    color: var(--ink-faint);
  }
  .empty-icon {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .empty p {
    margin: 0;
    max-width: 30ch;
    font-size: var(--fs-body);
    line-height: var(--lh-normal);
    color: var(--ink-soft);
  }
</style>
