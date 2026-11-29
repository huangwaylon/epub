export type WritingModePref = 'auto' | 'horizontal' | 'vertical'
export type ResolvedTheme = 'light' | 'sepia' | 'dark'
export type ThemeName = 'auto' | ResolvedTheme // 'auto' follows the OS colour scheme

export interface BookMeta {
  id: string // sha-256 of the file bytes
  title: string
  author: string
  language: string // BCP-47 tag from the EPUB, e.g. "ja"
  dir: 'ltr' | 'rtl' // the EPUB's page-progression direction
  cover?: Blob
  slug?: string // bundled books: the catalog slug, stable across rebuilds (the id is not)
  fileName: string
  fileSize: number
  addedAt: number
  lastOpenedAt: number
}

export interface ReadingProgress {
  bookId: string
  cfi: string // EPUB CFI from foliate's `relocate` event
  fraction: number // 0..1 overall progress, for the shelf ring
  label?: string // current TOC section label
  updatedAt: number
}

export const HIGHLIGHT_HEX = '#ffd54a'

/** A highlight or bookmark, anchored by CFI. A highlight with a `headword` is a saved WORD
 *  (from a dictionary card); without one it is a PASSAGE (drag-selected text). */
export interface Annotation {
  id: string
  bookId: string
  kind: 'highlight' | 'bookmark'
  cfi: string
  text: string
  /** Dictionary form of the looked-up word (e.g. 食べる for 食べた); word records only. */
  headword?: string
  sectionLabel?: string
  createdAt: number
}

export interface ReaderSettings {
  theme: ThemeName
  fontScale: number // 1 = 100%
  lineHeight: number
  marginScale: number // multiplies the base page margin
  fontFamily: 'serif' | 'sans'
  writingMode: WritingModePref
  /** Tap-to-define also saves the looked-up word to Highlights (off: the card offers "Save word"). */
  highlightLookups: boolean
  /** Show every unit's English (`.tsuzuri-en`); off, the card still shows it. Was `showTranslations`. */
  showEnglish: boolean
  sidewaysHintShown: boolean // the one-time "English runs sideways" hint was shown
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'auto',
  fontScale: 1,
  lineHeight: 1.9,
  marginScale: 1,
  fontFamily: 'serif',
  writingMode: 'auto',
  highlightLookups: true,
  showEnglish: true,
  sidewaysHintShown: false,
}
