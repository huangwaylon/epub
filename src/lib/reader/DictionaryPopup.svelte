<script lang="ts">
  import type { Sense } from '../../services/jp/lookupTypes'
  import { chooseSide, placeNearWord, roomNearWord } from '../util/anchoredPosition'
  import { viewportSize } from '../../services/viewport'
  import { pitchKind, pitchLabel } from '../util/pitch'
  import type { DefineSession } from './defineCard.svelte'
  import Icon from '../components/Icon.svelte'
  import DictProgress from '../components/DictProgress.svelte'

  type Props = { session: DefineSession; onsave: () => void; onremove: () => void }
  let { session, onsave, onremove }: Props = $props()

  let card = $state<HTMLDivElement>()
  let body = $state<HTMLDivElement>()

  // Tab asks for focus (never on touch: iOS would scroll); on the scroller, so keys scroll it.
  $effect(() => {
    if (!session.focus || !body) return
    body.focus({ preventScroll: true })
    session.focus = false
  })

  const loading = $derived(session.outcome === 'loading' && !session.needsDownload)
  // The skeleton shows only after 150 ms; most lookups land sooner and would flicker.
  let slow = $state(false)
  $effect(() => {
    void session.key // re-armed per card: not inherited from a lookup that ran while closed
    slow = false
    if (!loading || !session.open) return
    const t = setTimeout(() => (slow = true), 150)
    return () => clearTimeout(t)
  })

  const result = $derived(session.result)
  const first = $derived(result?.entries[0])
  const record = $derived(session.record)
  // A record of another headword (a tap on 見上げていた's い → いる) is just "a highlight".
  const savedWord = $derived(!!record?.headword && record.headword === first?.headword)
  // One record per headword: it may be at another occurrence, which this one doesn't show.
  const savedElsewhere = $derived(savedWord && record!.cfi !== session.cfi)
  // A highlight is removable even when nothing matches (、 or a name inside it).
  const canSave = $derived(!session.needsDownload && !!(record || (first && session.cfi)))

  /** Collapsed: entry 0 with up to this many senses, then a "More meanings" button. */
  const COLLAPSED_SENSES = 5
  let expanded = $state(false)
  $effect.pre(() => {
    void result
    expanded = false
  })
  const hiddenSenses = $derived(first ? Math.max(0, first.senses.length - COLLAPSED_SENSES) : 0)
  const moreEntries = $derived(result ? result.entries.length - 1 : 0)
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const moreLabel = $derived(
    [hiddenSenses && `+${count(hiddenSenses, 'sense', 'senses')}`, moreEntries && count(moreEntries, 'more entry', 'more entries')].filter(Boolean).join(' · '),
  )

  /** POS only when it changes from the previous sense of the same entry. */
  const posShown = (senses: Sense[], i: number) => senses[i].pos.length > 0 && (i === 0 || senses[i].pos.join() !== senses[i - 1].pos.join())

  // Place against the word on anchor changes and card resizes, before paint (hidden until
  // placed). Horizontal text opens below the word (above when below is cramped), 縦書き beside
  // the column (right, the text already read, then left, then above/below); the card keeps
  // that side and its height is capped to the room there (it scrolls inside), so it never
  // covers the word or jumps.
  let pos = $state<{ left: number; top: number } | null>(null)
  let maxH = $state(0) // in the style attribute: Svelte rewrites it whenever `pos` changes
  let cardH = $state(0) // re-place on card resizes
  let side: 'before' | 'after' | undefined
  let placedKey = -1
  $effect(() => {
    if (!session.open || !card) return void ((pos = null), (maxH = 0))
    const ro = new ResizeObserver(() => (cardH = card!.offsetHeight))
    ro.observe(card)
    return () => ro.disconnect()
  })
  $effect(() => {
    const a = session.anchor
    if (!session.open || !card || !a || !cardH) return
    const v = session.vertical
    const fresh = placedKey !== session.key
    if (fresh) side = undefined
    const w = card.offsetWidth // this card's, not the previous card's
    const room = (prefer?: 'before' | 'after') => roomNearWord(a, w, v, { gap: 16, margin: 12, prefer })
    let prefer = side ?? (v ? undefined : ('after' as const))
    // A cramped side (a word near the bottom) gives way to a roomier one.
    if (prefer) {
      const chosen = chooseSide(prefer, room(prefer), room(prefer === 'after' ? 'before' : 'after'))
      if (chosen !== side) side = undefined
      prefer = chosen
    }
    const opts = { gap: 16, margin: 12, prefer }
    const r = room(prefer)
    const cap = Math.max(0.46 * viewportSize().h, Math.min(320, viewportSize().h - 24))
    maxH = Math.floor(Math.max(120, Math.min(cap, r)))
    card.style.maxHeight = `${maxH}px` // now, for the height measured below
    const p = placeNearWord(a, w, card.offsetHeight, v, opts)
    // The side locks with the first result: a small loading card fits in a narrow gap the
    // result would then be squeezed into.
    if (!loading) side ??= v && p.left >= a.right ? 'after' : v && p.left + w <= a.left ? 'before' : p.top >= a.bottom ? 'after' : 'before'
    pos = p
    placedKey = session.key
    if (fresh) session.placed(r)
  })
</script>

{#if session.open}
  <div
    bind:this={card}
    class="popup"
    style="left:{pos?.left ?? 0}px; top:{pos?.top ?? 0}px;{maxH ? ` max-height:${maxH}px;` : ''}{pos ? '' : ' opacity:0; pointer-events:none'}"
    role="region"
    aria-label={first?.headword ?? 'Dictionary'}
  >
    <p class="sr-only" aria-live="polite">
      {first ? [first.headword, first.kanaOnly ? '' : first.reading, first.senses[0]?.glosses.join('; ')].filter(Boolean).join(', ') : ''}
    </p>
    <div bind:this={body} class="body" aria-busy={loading} tabindex="-1">
      {#if session.needsDownload}
        <div class="download"><DictProgress compact /></div>
      {:else if loading}
        <div class="skel" role="status" aria-label="Looking up" class:show={slow}>
          <div class="skeleton sk-head"></div>
          <div class="skeleton sk-line"></div>
          <div class="skeleton sk-line short"></div>
        </div>
      {:else if session.outcome !== 'loading' && session.outcome.kind === 'unavailable'}
        <div class="none">
          <span>Couldn’t look this up.</span>
          <button class="text-btn" onclick={() => session.retry()}>Try again</button>
        </div>
      {:else if result && first}
        <div class="entry" role="group" aria-labelledby="dict-head-0">
          {#if first.reasons?.length}
            <div class="reasons">
              {#each first.reasons as r}<span class="chip">{r}</span>{/each}
            </div>
          {/if}
          <div class="head">
            <h3 class="word" id="dict-head-0" lang="ja">{first.headword}</h3>
            {#if !first.kanaOnly && first.reading}<span class="reading" lang="ja">{first.reading}</span>{/if}
            {#if first.pitch !== undefined}
              <span class="chip pitch"><span lang="ja" aria-hidden="true">{pitchKind(first.reading, first.pitch)} {first.pitch}</span><span class="sr-only">{pitchLabel(first.pitch)}</span></span>
            {/if}
          </div>
          <ol class="senses">
            {#each expanded ? first.senses : first.senses.slice(0, COLLAPSED_SENSES) as sense, i}
              <li>
                {#if posShown(first.senses, i)}<span class="pos">{sense.pos.join(', ')}</span>{/if}
                {#if sense.misc?.length}<span class="pos">{sense.misc.join(', ')}</span>{/if}
                <span class="gloss">{sense.glosses.join('; ')}</span>
              </li>
            {/each}
          </ol>
        </div>
        {#if expanded}
          {#each result.entries.slice(1) as entry, i (entry.id ?? entry.headword + entry.reading + ':' + i)}
            <div class="row" role="group" aria-label={entry.headword}>
              <h3 class="row-word" lang="ja">{entry.headword}</h3>
              {#if !entry.kanaOnly && entry.reading}<span class="row-reading" lang="ja">{entry.reading}</span>{/if}
              {#if entry.reasons?.length}<span class="row-reason">{entry.reasons.join(', ')}</span>{/if}
              <span class="row-gloss">{entry.senses[0]?.glosses.join('; ')}</span>
            </div>
          {/each}
        {:else if moreLabel}
          <button class="text-btn more" onclick={() => (expanded = true)}>More meanings ({moreLabel})</button>
        {/if}
      {:else}
        <div class="none">
          <Icon name="search" size="sm" />
          <span>No dictionary match.</span>
        </div>
      {/if}
    </div>
    <!-- The tapped unit's English: selectable, never looks anything up. Without a dictionary
         it leads visually (order: -1) while Tab still reaches the Download button first. -->
    {#if session.translation && session.translationOpen}
      <p class="tr-text" class:first={session.needsDownload} id="tz-translation" lang="en">{session.translation}</p>
    {/if}
    {#if session.translation || canSave}
      <div class="strip">
        {#if session.translation}
          <button class="text-btn tr-toggle" aria-expanded={session.translationOpen} aria-controls="tz-translation" onclick={() => session.toggleTranslation()}>
            <Icon name="languages" size="sm" />Translation<span class="chev" aria-hidden="true"><Icon name="chevron-down" size="sm" /></span>
          </button>
        {/if}
        {#if canSave}
          <button class="text-btn save" class:on={!!record} onclick={record ? onremove : onsave} title={savedElsewhere ? record!.sectionLabel : undefined}>
            <span class="hl-swatch" class:filled={!!record} aria-hidden="true"></span>
            {savedElsewhere ? 'Saved elsewhere · Remove' : savedWord ? 'Saved · Remove' : record ? 'Remove highlight' : 'Save word'}
          </button>
        {/if}
      </div>
    {/if}
    <!-- Last in tab order: Tab goes card → translation → strip → Close. -->
    <button class="icon-btn close" aria-label="Close" onclick={() => session.close()}>
      <Icon name="x" size="sm" />
    </button>
  </div>
{/if}

<style>
  .popup {
    position: fixed;
    z-index: var(--z-popup);
    display: flex;
    flex-direction: column;
    width: 340px;
    /* Before placement; then capped inline to the room beside the word (see the effect). */
    max-height: max(46dvh, min(320px, calc(100dvh - 24px)));
    background: var(--paper-raised);
    border-radius: var(--r-lg);
    box-shadow: var(--glass-edge), var(--shadow-3);
    animation: pop var(--dur-fast) var(--ease-out);
  }
  /* A phone: full width with equal 12px gaps (placeNearWord clamps with the same margin). */
  @media (max-width: 480px) {
    .popup {
      width: calc(100vw - 24px - var(--safe-left, 0px) - var(--safe-right, 0px));
    }
  }
  @media (min-width: 1024px) {
    .popup {
      width: 360px;
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.96);
    }
  }
  .body {
    flex: 1 1 auto;
    min-height: 64px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    padding: var(--sp-3) var(--sp-4);
    outline: none;
  }
  /* Content scrolled into the bottom padding fades, so overflow reads as scrollable. */
  .body,
  .tr-text {
    mask-image: linear-gradient(#000 calc(100% - var(--sp-3)), transparent);
  }
  /* 44pt × in the corner; the first line of every state leaves room for it, so a long
     headword never runs underneath. */
  .close {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 1;
    color: var(--ink-faint);
  }
  /* Clear of the close button. */
  .entry > :first-child,
  .none,
  .skel,
  .download,
  .tr-text.first {
    padding-inline-end: var(--sp-8);
  }
  /* Centred in the body's 64px minimum (a one-line "Downloading… N%" + bar sat top-heavy). */
  .download {
    display: grid;
    gap: var(--sp-2);
    align-content: center;
    min-height: calc(64px - 2 * var(--sp-3));
  }

  .skel {
    display: grid;
    gap: var(--sp-2);
    padding-block: var(--sp-1);
    opacity: 0;
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  .skel.show {
    opacity: 1;
  }
  .sk-head {
    width: 44%;
    height: 24px;
  }
  .sk-line {
    height: 12px;
  }
  .sk-line.short {
    width: 70%;
  }

  .reasons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  .chip {
    font-size: var(--fs-caption);
    font-weight: 600;
    line-height: 1.4;
    color: var(--accent);
    background: var(--accent-soft);
    padding: 2px var(--sp-2);
    border-radius: var(--r-full);
  }
  .pitch {
    font-weight: 500;
    color: var(--ink-soft);
    background: var(--control-track);
  }
  .entry {
    padding: var(--sp-1) 0;
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: var(--sp-1) var(--sp-3);
    flex-wrap: wrap;
  }
  .word {
    margin: 0;
    font-family: var(--font-serif);
    font-size: var(--fs-headword);
    font-weight: 600;
    line-height: 1.25;
  }
  .reading,
  .row-reading {
    font-size: var(--fs-body);
    color: var(--accent);
  }
  .senses {
    margin: var(--sp-2) 0 0;
    padding-inline-start: var(--sp-5);
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }
  .senses li {
    font-size: var(--fs-body);
    line-height: 1.45;
    color: var(--ink);
  }
  .senses li::marker {
    color: var(--ink-faint);
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
  }
  .pos {
    font-size: var(--fs-caption);
    font-style: italic;
    color: var(--ink-faint);
    margin-inline-end: var(--sp-2);
  }
  .gloss {
    display: block; /* under its labels: every sense's gloss starts at the same x */
  }
  .none {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: 28px;
    color: var(--ink-soft);
    font-size: var(--fs-body);
  }

  /* Expanded: the other entries as compact one-line rows. */
  .row {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    min-width: 0;
    padding: var(--sp-2) 0;
    border-top: 1px solid var(--line);
    font-size: var(--fs-footnote);
    white-space: nowrap;
  }
  .row-word {
    margin: 0;
    font-family: var(--font-serif);
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .row-reason {
    color: var(--ink-faint);
    font-style: italic;
  }
  .row-gloss {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ink-soft);
  }
  .more {
    margin-inline-start: calc(-1 * var(--sp-2));
  }

  /* Horizontal in every writing mode (the card is outside the book); scrolls on its own so
     the definition above stays in view. */
  .tr-text {
    flex: 0 1 auto;
    min-height: 2.9em;
    max-height: min(10.5em, 24dvh);
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    overflow-y: auto;
    overscroll-behavior: contain;
    border-top: 1px solid var(--line);
    font-family: var(--font-latin-serif);
    font-size: 16px;
    line-height: 1.45;
    color: var(--ink);
    -webkit-user-select: text;
    user-select: text;
  }
  .tr-text.first {
    order: -1;
    border-top: 0;
    border-bottom: 1px solid var(--line);
  }

  /* One 44pt action strip: the Translation disclosure leading, the save action trailing. */
  .strip {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 0 var(--sp-2);
    border-top: 1px solid var(--line);
  }
  .strip .text-btn {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    white-space: nowrap;
  }
  .chev {
    display: flex;
    color: var(--ink-faint);
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .tr-toggle[aria-expanded='true'] .chev {
    transform: rotate(180deg);
  }
  .save {
    margin-inline-start: auto;
  }
  .save.on {
    color: var(--ink-soft);
  }
</style>
