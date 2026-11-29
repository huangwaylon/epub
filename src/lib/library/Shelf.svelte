<script lang="ts" module>
  import { lazy } from '../util/lazy'
  // Lazy: ShelfSettings pulls in jpdict-idb, which stays out of the cold-start chunk.
  const loadSettings = lazy(() => import('./ShelfSettings.svelte').then((m) => m.default))
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import type { BookMeta } from '../../services/types'
  import { library, refreshLibrary, importFiles, trashBook, markOpened } from '../../stores/library.svelte'
  import { openReader, warmReader } from '../../stores/nav.svelte'
  import Icon from '../components/Icon.svelte'
  import Sheet from '../components/Sheet.svelte'
  import StateMessage from '../components/StateMessage.svelte'
  import BookCover from './BookCover.svelte'
  import { tapVerb } from '../util/tapVerb'
  import {
    catalog,
    loadCatalog,
    entryStatus,
    availableEntries,
    downloadBook,
    downloadAll,
    reconcileSupersedes,
  } from '../../stores/catalog.svelte'
  import { bookUrl, type CatalogEntry } from '../../services/catalog'

  function fmtSize(n: number): string {
    return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
  }

  let fileInput: HTMLInputElement
  let menuFor = $state<BookMeta | null>(null)
  let settingsOpen = $state(false)
  let settingsComp = $state<ReturnType<typeof loadSettings> | null>(null)

  /** Retries a failed chunk load on every open (a loaded chunk is memoised). */
  function openSettings() {
    settingsOpen = true
    settingsComp = loadSettings()
  }

  // Mounting means the Reader has closed: finish updates skipped while their old copy was open
  // (or interrupted), once the library and catalog slugs are current.
  onMount(() => void Promise.all([refreshLibrary(), loadCatalog()]).then(reconcileSupersedes))

  const empty = $derived(library.books.length === 0 && library.importing === 0)
  const available = $derived(library.loading ? [] : availableEntries())
  const availableBytes = $derived(available.reduce((n, e) => n + e.size, 0))
  let downloadingAll = $state(false)
  const anyDownloading = $derived(available.some((e) => entryStatus(e).kind === 'downloading'))

  /** "EN" alone when (nearly) fully translated, else with the share of text covered. */
  function enLabel(e: CatalogEntry): { text: string; title: string } | null {
    const c = e.translation?.coverage
    if (c == null) return null
    const pct = Math.round(c * 100)
    return c >= 0.995
      ? { text: 'EN', title: 'Includes an English translation' }
      : { text: `EN ${pct}%`, title: `English translation for ${pct}% of the text` }
  }

  function pick(e: Event) {
    const input = e.target as HTMLInputElement
    if (input.files?.length) importFiles(input.files)
    input.value = ''
  }

  function open(b: BookMeta) {
    menuFor = null
    openReader(b.id)
    void markOpened(b.id).catch(() => {})
  }

  /** null = never opened ("New"). */
  function percent(id: string): number | null {
    const p = library.progress[id]
    return p ? Math.round((p.fraction ?? 0) * 100) : null
  }
</script>

<!-- Sheets stay siblings of this, so `inert` here leaves them usable. -->
<div class="shelf" inert={menuFor !== null || settingsOpen}>
  <header class="bar">
    <h1><span lang="ja">蔵書</span><span class="sub">Library</span></h1>
    <div class="actions">
      <button class="icon-btn raised" onclick={openSettings} aria-label="Settings">
        <Icon name="gear" />
      </button>
      <button class="icon-btn btn-primary" onclick={() => fileInput.click()} aria-label="Import book">
        <Icon name="plus" />
      </button>
    </div>
  </header>

  {#if library.loading}
    <div class="state"><div class="spinner delayed"></div></div>
  {:else if library.error}
    <div class="state">
      <StateMessage
        icon="book"
        title="Library unavailable"
        body={library.error}
        primary={{ label: 'Try again', run: () => void refreshLibrary() }}
      />
    </div>
  {:else}
    {#if empty}
      <div class="intro">
        <h2>Your shelf is empty</h2>
        <p>
          {available.length ? `Download one of the included books, or ${tapVerb().toLowerCase()}` : tapVerb()} + to add an EPUB from Files or
          iCloud Drive. While reading, {tapVerb().toLowerCase()} any Japanese word to look it up (get the offline dictionary in
          <button class="link" onclick={openSettings}>Settings</button>).
        </p>
      </div>
    {:else}
      <div class="grid" aria-busy={library.importing > 0}>
        {#each { length: library.importing } as _, i (i)}
          <div class="card skeleton-card" aria-hidden="true">
            <div class="skeleton cover-skel"></div>
            <div class="meta">
              <div class="skeleton line"></div>
              <div class="skeleton line short"></div>
            </div>
          </div>
        {/each}
        {#each library.books as book (book.id)}
          {@const p = percent(book.id)}
          <div class="card-wrap">
            <button
              class="card"
              onclick={() => open(book)}
              onpointerdown={warmReader}
              oncontextmenu={(e) => {
                e.preventDefault()
                menuFor = book
              }}
            >
              <div class="cover-wrap">
                <BookCover {book} />
              </div>
              <div class="meter" aria-hidden="true">
                {#if p !== null && p > 0}<div style="width:{p}%"></div>{/if}
              </div>
              <div class="meta">
                <div class="title" id="bt-{book.id}" lang="ja">{book.title}</div>
                <div class="sub-line">
                  {#if book.author}<span class="author" lang="ja">{book.author}</span>{/if}
                  <span class="pct" class:new={p === null}>{p === null ? 'New' : p >= 100 ? 'Finished' : `${p}%`}</span>
                </div>
              </div>
            </button>
            <!-- labelledby, not an English aria-label: the title keeps its lang="ja". -->
            <button class="icon-btn more" onclick={() => (menuFor = book)} aria-labelledby="bo-{book.id} bt-{book.id}">
              <span id="bo-{book.id}" hidden>Options for</span>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
              </svg>
            </button>
          </div>
        {/each}
      </div>
    {/if}

    {#if available.length > 0}
      <section class="bundled" class:first={empty} aria-labelledby="bundled-h">
        <div class="section-head">
          <h2 id="bundled-h">Included books</h2>
          {#if available.length > 1}
            <button class="btn btn-tinted get-all" onclick={() => ((downloadingAll = true), downloadAll().finally(() => (downloadingAll = false)))} disabled={downloadingAll || anyDownloading}>
              <Icon name="download" size="sm" />
              {downloadingAll ? 'Downloading…' : `Download all · ${fmtSize(availableBytes)}`}
            </button>
          {/if}
        </div>
        <p class="section-hint">Japanese novels with English translations. Download to read offline.</p>
        <div class="grid">
          {#each available as entry (entry.id)}
            {@const st = entryStatus(entry)}
            {@const en = enLabel(entry)}
            {@const pct = st.kind === 'downloading' ? Math.round(st.progress * 100) : 0}
            <button
              class="card bundled-card"
              class:busy={st.kind === 'downloading'}
              aria-labelledby="cp-{entry.id} ct-{entry.id} cs-{entry.id}"
              aria-busy={st.kind === 'downloading'}
              onclick={() => {
                if (st.kind !== 'downloading') void downloadBook(entry.id)
              }}
            >
              <div class="cover-wrap">
                <BookCover
                  book={{ id: entry.id, title: entry.title, author: entry.author }}
                  src={entry.cover ? bookUrl(entry.cover) : undefined}
                />
                {#if en}<span class="badge" title={en.title}>{en.text}</span>{/if}
              </div>
              <div class="meter" aria-hidden="true">
                {#if st.kind === 'downloading'}<div style="width:{pct}%"></div>{/if}
              </div>
              <span id="cp-{entry.id}" hidden>
                {st.kind === 'downloading' ? 'Downloading' : st.kind === 'error' ? `${st.message} Retry download of` : st.kind === 'update' ? 'Update' : 'Download'}
              </span>
              <span id="cs-{entry.id}" hidden>{st.kind === 'downloading' ? `${pct}%` : fmtSize(entry.size)}</span>
              <div class="meta">
                <div class="title" id="ct-{entry.id}" lang="ja">{entry.title}</div>
                {#if entry.author}<div class="sub-line"><span class="author" lang="ja">{entry.author}</span></div>{/if}
              </div>
              <span class="get" class:err={st.kind === 'error'} aria-hidden="true">
                {#if st.kind === 'downloading'}
                  <span class="spinner small"></span><span class="num">{pct}%</span>
                {:else}
                  <Icon name="download" size="sm" />
                  <span>{st.kind === 'error' ? 'Retry' : st.kind === 'update' ? 'Update' : fmtSize(entry.size)}</span>
                {/if}
              </span>
              <!-- Announced via the toast and the button's label; a button's children are presentational. -->
              {#if st.kind === 'error'}<span class="err-msg" aria-hidden="true">{st.message}</span>{/if}
            </button>
          {/each}
        </div>
      </section>
    {:else if catalog.error && empty}
      <p class="catalog-err">
        {catalog.error}
        <button class="link" onclick={() => void loadCatalog()}>Try again</button>
      </p>
    {/if}
  {/if}
</div>

<input
  bind:this={fileInput}
  type="file"
  accept=".epub,application/epub+zip"
  multiple
  hidden
  onchange={pick}
/>

<Sheet open={menuFor !== null} title={menuFor?.title} titleLang="ja" onclose={() => (menuFor = null)}>
  {#if menuFor}
    {@const b = menuFor}
    <div class="menu">
      <button class="row" onclick={() => open(b)}>
        <Icon name="book" /> <span>Read</span>
      </button>
      <button class="row danger" onclick={() => (trashBook(b.id), (menuFor = null))}>
        <Icon name="trash" /> <span>Remove from library</span>
      </button>
    </div>
  {/if}
</Sheet>

<Sheet bind:open={settingsOpen} title="Settings">
  {#await settingsComp}
    <div class="state small"><div class="spinner delayed"></div></div>
  {:then SettingsComp}
    {#if SettingsComp}<SettingsComp />{/if}
  {:catch}
    <StateMessage
      icon="gear"
      title="Couldn’t load Settings"
      body="Check your connection and try again."
      primary={{ label: 'Try again', run: () => (settingsComp = loadSettings()) }}
    />
  {/await}
</Sheet>

<style>
  .shelf {
    height: 100%;
    overflow-y: auto;
    padding: calc(var(--safe-top) + var(--sp-2)) calc(var(--safe-right) + var(--sp-5))
      calc(var(--safe-bottom) + var(--sp-7)) calc(var(--safe-left) + var(--sp-5));
  }
  .bar {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    padding: var(--sp-2) 0 var(--sp-5);
  }
  h1 {
    margin: 0;
    font-family: var(--font-serif);
    font-size: var(--fs-display);
    font-weight: 600;
    letter-spacing: 0.02em;
    display: flex;
    align-items: baseline;
    gap: var(--sp-3);
  }
  .sub {
    font-family: var(--font-ui);
    font-size: var(--fs-footnote);
    font-weight: 500;
    color: var(--ink-faint);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .actions {
    display: flex;
    gap: var(--sp-3);
  }
  .raised {
    background: var(--paper-raised);
    box-shadow: var(--shadow-1);
  }
  :global([data-theme='dark']) .raised {
    box-shadow: var(--shadow-1), var(--glass-edge);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
    gap: var(--sp-6) var(--sp-4);
  }
  @media (min-width: 768px) and (min-height: 500px) {
    .shelf {
      padding-left: calc(var(--safe-left) + var(--sp-10));
      padding-right: calc(var(--safe-right) + var(--sp-10));
    }
    .bar,
    .grid,
    .state,
    .bundled,
    .intro,
    .catalog-err {
      max-width: 1120px;
      margin-inline: auto;
    }
    .grid {
      grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
      gap: var(--sp-10) var(--sp-7);
    }
    .bar {
      padding-top: var(--sp-4);
      padding-bottom: var(--sp-7);
    }
  }
  .card {
    text-align: start;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    /* Skip off-screen cards; the padding/negative margin keeps the paint-contained shadow. */
    content-visibility: auto;
    contain-intrinsic-size: auto 150px auto 280px;
    padding: var(--sp-3);
    margin: calc(-1 * var(--sp-3));
    width: calc(100% + 2 * var(--sp-3)); /* a shrink-to-fit button grew to its intrinsic size */
  }
  @media (min-width: 768px) and (min-height: 500px) {
    .card {
      contain-intrinsic-size: auto 200px auto 380px; /* the wider columns' cards (content box ~202×362-402 on iPad) */
    }
  }
  .card:focus-visible {
    outline-offset: 3px;
    border-radius: var(--r-md);
  }
  .card-wrap {
    position: relative;
    align-self: start; /* hug its own card, so `.more` stays by its text in an uneven row */
  }
  /* Title row's end, off the artwork. Always on touch (44pt); fine pointer: hover/focus. */
  .more {
    position: absolute;
    bottom: calc(-1 * var(--sp-3));
    right: calc(-1 * var(--sp-3));
    color: var(--ink-soft);
    transition: opacity var(--dur-fast) var(--ease-out);
  }
  @media (hover: hover) and (pointer: fine) {
    .card-wrap:not(:hover, :focus-within) .more {
      opacity: 0;
      pointer-events: none;
    }
  }
  .cover-wrap {
    position: relative;
    transition: transform var(--dur-fast) var(--ease-out);
  }
  .card:active .cover-wrap {
    transform: scale(var(--press-scale));
    transition-duration: var(--dur-instant);
  }
  .meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-inline-end: var(--sp-8); /* clear of `.more`'s 44pt box */
  }
  .title {
    font-family: var(--font-serif);
    font-size: var(--fs-body);
    font-weight: 600;
    line-height: var(--lh-tight);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .sub-line {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    font-size: var(--fs-caption);
    color: var(--ink-faint);
  }
  .author {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pct {
    flex: none;
    margin-inline-start: auto;
    font-variant-numeric: tabular-nums;
  }
  .pct.new {
    color: var(--accent);
    font-weight: 600;
  }

  .bundled {
    margin-top: var(--sp-8);
    padding-top: var(--sp-5);
    border-top: 1px solid var(--line);
  }
  .bundled.first {
    margin-top: var(--sp-2);
    padding-top: 0;
    border-top: 0;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-4);
  }
  .section-head h2 {
    margin: 0;
    font-size: var(--fs-title);
    font-weight: 650;
  }
  .get-all {
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    font-variant-numeric: tabular-nums;
  }
  .section-hint {
    margin: var(--sp-1) 0 var(--sp-5);
    font-size: var(--fs-footnote);
    color: var(--ink-faint);
  }
  .badge {
    position: absolute;
    top: var(--sp-2);
    inset-inline-end: var(--sp-2);
    padding: 2px 7px;
    border-radius: var(--r-full);
    font-size: var(--fs-caption);
    font-weight: 700;
    letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
    background: var(--paper-raised);
    box-shadow: var(--glass-edge);
  }
  .get {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 var(--sp-3) 0 10px;
    border-radius: var(--r-full);
    font-size: var(--fs-footnote);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--accent);
    background: var(--accent-soft);
    transition: background var(--dur-fast) var(--ease-out);
  }
  .bundled-card:active .get {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .get.err {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .get .num {
    min-width: 4ch;
  }
  .spinner.small {
    --spinner-size: 14px;
    border-width: 2px;
  }
  .busy {
    cursor: progress;
  }
  .busy .cover-wrap {
    opacity: 0.7;
  }
  .err-msg {
    font-size: var(--fs-caption);
    line-height: var(--lh-tight);
    color: var(--danger);
  }
  .catalog-err {
    margin: var(--sp-4) auto 0;
    text-align: center;
    font-size: var(--fs-footnote);
    color: var(--ink-faint);
  }

  .cover-skel {
    aspect-ratio: 2 / 3;
    border-radius: var(--r-sm);
  }
  .line {
    height: 12px;
    margin-top: var(--sp-1);
  }
  .line.short {
    width: 55%;
  }

  .state {
    display: grid;
    place-items: center;
    min-height: 60dvh;
  }
  .state.small {
    min-height: 160px;
  }
  /* Compact, so the included books sit above the fold on a landscape phone. */
  .intro {
    margin-bottom: var(--sp-6);
    padding: var(--sp-4) var(--sp-5);
    border-radius: var(--r-md);
    background: var(--paper-raised);
    box-shadow: var(--shadow-1);
  }
  .intro h2 {
    margin: 0 0 var(--sp-1);
    font-size: var(--fs-callout);
    font-weight: 650;
  }
  .intro p {
    margin: 0;
    max-width: 68ch;
    font-size: var(--fs-footnote);
    line-height: var(--lh-normal);
    color: var(--ink-soft);
  }
  .link {
    padding: 0;
    color: var(--accent);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
    position: relative; /* 44pt target */
  }
  .link::after {
    content: '';
    position: absolute;
    inset: -12px -6px;
  }

  .menu {
    padding-bottom: var(--sp-2);
  }
  .row {
    width: 100%;
    min-height: var(--bar-h);
    display: flex;
    align-items: center;
    gap: var(--sp-4);
    padding: 0 var(--sp-1);
    font-size: var(--fs-callout);
  }
  .row + .row {
    border-top: 1px solid var(--line);
  }
  .row.danger {
    color: var(--danger);
  }
</style>
