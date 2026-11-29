/** Types shared by the reader modules; the public ones are re-exported from `./index`. */

/** What we report from foliate's `relocate` event. */
export interface RelocateDetail {
  cfi: string
  /** Page start in the book (0..1); 1 on the last page; NaN if unknown. */
  fraction: number
  tocItem?: { id?: number; label?: string; href?: string }
}

/** A foliate `book.toc` entry (`id` unique in the book). */
export interface TocItem {
  id?: number
  label?: string
  href?: string
  subitems?: TocItem[]
}

/** A tap: `doc` null in the margin; `ix/iy` content-doc client coords, `px/py` top-window. */
export interface TapInfo {
  doc: Document | null
  ix: number
  iy: number
  px: number
  py: number
  pointerType: string
}

/** A finished text selection; `rect` in top-window coordinates (for the toolbar). */
export interface SelectionInfo {
  doc: Document
  range: Range
  text: string // `selectionText`: no furigana or English
  rect: { left: number; top: number; width: number; height: number }
}

export interface ReaderCallbacks {
  onRelocate?: (d: RelocateDetail) => void
  onLoad?: (doc: Document, index: number) => void
  onTap?: (info: TapInfo) => void
  onTurn?: () => void // a user page turn is starting
  onSelection?: (info: SelectionInfo) => void
  onSelectionCleared?: () => void
  /** A keydown inside a content document (iframe key events never reach the window). */
  onKey?: (e: KeyboardEvent) => void
  onLink?: () => void // an internal link was followed
  onExternalLink?: (href: string) => void // set: foliate's `window.open` is suppressed
  /** True if an overlay was dismissed: the wheel stroke is swallowed, not turned. */
  dismissOverlay?: () => boolean
  onEnglish?: () => void // the book carries English (`.tsuzuri-en`); once per book
}

/** Minimal surface of foliate's <foliate-view> element that we use. */
export interface FoliateView extends HTMLElement {
  book: any
  renderer: any
  open(book: File | Blob | string): Promise<void>
  init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number): Promise<any>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  goToFraction(frac: number): Promise<void>
  getSectionFractions(): number[]
  getCFI(index: number, range: Range): string
  resolveCFI(cfi: string): { index: number; anchor?: unknown } | undefined
  addAnnotation(a: { value: string }, remove?: boolean): Promise<{ index: number; label: string }>
  deleteAnnotation(a: { value: string }): Promise<any>
  deselect(): void
  close(): void
}
