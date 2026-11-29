import type { Annotation } from '../services/types'
import { getAnnotations, putAnnotation, deleteAnnotation } from '../services/storage/db'
import { byReadingOrder, cfiSpan, spanContains, startPoint, type CfiSpan } from '../services/cfi'

/** The open book's highlights + bookmarks: an immutable `$state.raw` array replaced on every
 *  change (thousands of records, so nothing is deep-proxied). Mutate only through this module. */
let items = $state.raw<readonly Annotation[]>([])
let bookmarks: readonly Annotation[] = []
let loadedBookId = ''

export const annotations = {
  get items(): readonly Annotation[] {
    return items
  },
  get bookmarks(): readonly Annotation[] {
    void items
    return bookmarks
  },
}

/** Non-reactive indexes rebuilt with `items`, so per-tap checks never scan the array. */
const byId = new Map<string, Annotation>()
const highlightsByCFI = new Map<string, Annotation[]>()
const wordsByHeadword = new Map<string, Annotation>()
/** Highlight spans per section (`epubcfi(/6/n!`), each CFI parsed once per book. */
const spansBySection = new Map<string, { cfi: string; span: CfiSpan }[]>()
const spanCache = new Map<string, CfiSpan | null>()
const sectionOf = (cfi: string) => cfi.slice(0, cfi.indexOf('!') + 1)

function setItems(next: readonly Annotation[]): void {
  items = next
  byId.clear()
  highlightsByCFI.clear()
  wordsByHeadword.clear()
  spansBySection.clear()
  const marks: Annotation[] = []
  for (const a of next) {
    byId.set(a.id, a)
    if (a.kind === 'bookmark') marks.push(a)
    else {
      const dupe = highlightsByCFI.get(a.cfi)
      if (dupe) dupe.push(a)
      else {
        highlightsByCFI.set(a.cfi, [a])
        if (!spanCache.has(a.cfi)) spanCache.set(a.cfi, cfiSpan(a.cfi))
        const span = spanCache.get(a.cfi)
        const head = sectionOf(a.cfi)
        if (span && head) spansBySection.get(head)?.push({ cfi: a.cfi, span }) ?? spansBySection.set(head, [{ cfi: a.cfi, span }])
      }
      if (a.headword && !wordsByHeadword.has(a.headword)) wordsByHeadword.set(a.headword, a)
    }
  }
  bookmarks = marks
}

const persist = (p: Promise<void>) => void p.catch((err) => console.warn('Could not persist annotation', err))

/** A slow load for a book already left must not land in the next one. */
let loadGen = 0

export async function loadAnnotations(bookId: string): Promise<void> {
  const gen = ++loadGen
  const loaded = await getAnnotations(bookId)
  if (gen !== loadGen) return
  loadedBookId = bookId
  spanCache.clear()
  setItems(loaded)
}

export function clearAnnotations(): void {
  loadGen++
  loadedBookId = ''
  spanCache.clear()
  setItems([])
}

/** Paints a restored highlight in the open book; registered by the Reader while mounted. */
let painter: { bookId: string; paint: (cfi: string) => void } | null = null

export function setHighlightPainter(bookId: string, paint: ((cfi: string) => void) | null): void {
  if (paint) painter = { bookId, paint }
  else if (painter?.bookId === bookId) painter = null
}

export function highlightAt(cfi: string): Annotation | undefined {
  return highlightsByCFI.get(cfi)?.[0]
}

/** Another highlight whose range contains `cfi`'s start; parses only `cfi`. */
function highlightContaining(cfi: string): Annotation | undefined {
  const spans = spansBySection.get(sectionOf(cfi))
  const p = spans && startPoint(cfi)
  if (!p) return undefined
  for (const s of spans) if (s.cfi !== cfi && spanContains(s.span, p)) return highlightsByCFI.get(s.cfi)?.[0]
  return undefined
}

/** The record a tapped word is already saved in: the highlight at `cfi`, one containing it,
 *  or a word record of the same headword elsewhere in the book (one record per headword). */
export function savedRecord(cfi: string, headword?: string): Annotation | undefined {
  return highlightAt(cfi) ?? highlightContaining(cfi) ?? (headword ? wordsByHeadword.get(headword) : undefined)
}

/** The single highlight create path, deduped on CFI (returns the existing record); persists
 *  in the background. A `headword` makes it a word record. */
export function addHighlightRecord(o: Pick<Annotation, 'bookId' | 'cfi' | 'text' | 'sectionLabel' | 'headword'>): Annotation {
  const existing = highlightAt(o.cfi)
  if (existing) return existing
  const { headword, ...rest } = o
  const annotation: Annotation = { ...rest, id: newId(), kind: 'highlight', text: o.text.slice(0, 240), createdAt: Date.now() }
  if (headword) annotation.headword = headword
  setItems([...items, annotation])
  persist(putAnnotation(annotation))
  return annotation
}

/** Remove every highlight record at `cfi` (older data may hold duplicates); returns the first. */
export function removeHighlightRecord(cfi: string): Annotation | undefined {
  const gone = highlightsByCFI.get(cfi)
  if (!gone?.length) return undefined
  const ids = new Set(gone.map((a) => a.id))
  setItems(items.filter((a) => !ids.has(a.id)))
  for (const id of ids) persist(deleteAnnotation(id))
  return gone[0]
}

/** Put deleted records back (Undo), with or without a Reader mounted. Skips a record whose
 *  CFI (highlights) or id is present; the open book's go back into memory and are painted. */
export async function restoreAnnotations(list: readonly Annotation[]): Promise<void> {
  const seen = new Set<string>()
  const fresh = list.filter((a) => {
    const key = a.kind === 'highlight' ? `h:${a.bookId}:${a.cfi}` : `b:${a.id}`
    if (seen.has(key)) return false
    seen.add(key)
    if (a.bookId !== loadedBookId) return true
    return !byId.has(a.id) && !(a.kind === 'highlight' && highlightsByCFI.has(a.cfi))
  })
  const here = fresh.filter((a) => a.bookId === loadedBookId)
  if (here.length) {
    setItems([...items, ...here])
    const p = painter?.bookId === loadedBookId ? painter.paint : null
    if (p) for (const a of here) if (a.kind === 'highlight') p(a.cfi)
  }
  await Promise.all(fresh.map((a) => putAnnotation(a)))
}

type HighlightGroup = { label: string; items: Annotation[] }

let groupsFor: readonly Annotation[] | null = null
let groupsMemo: HighlightGroup[] = []

export const UNTITLED_SECTION = 'Untitled section'

/** The open book's highlights in reading order, in runs by section; memoised on `items`. */
export function highlightGroups(): HighlightGroup[] {
  if (groupsFor === items) return groupsMemo
  const out: HighlightGroup[] = []
  for (const a of byReadingOrder(items.filter((x) => x.kind === 'highlight'))) {
    const label = a.sectionLabel?.trim() || UNTITLED_SECTION
    const last = out[out.length - 1]
    if (last?.label === label) last.items.push(a)
    else out.push({ label, items: [a] })
  }
  groupsFor = items
  return (groupsMemo = out)
}

export async function saveAnnotation(a: Annotation): Promise<void> {
  setItems(byId.has(a.id) ? items.map((x) => (x.id === a.id ? a : x)) : [...items, a])
  await putAnnotation(a)
}

export async function removeAnnotation(id: string): Promise<void> {
  if (byId.has(id)) setItems(items.filter((x) => x.id !== id))
  await deleteAnnotation(id)
}

export function newId(): string {
  return crypto.randomUUID()
}
