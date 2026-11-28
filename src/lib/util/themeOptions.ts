import type { ThemeName } from '../../services/types'

/** Theme choices for the Display and shelf settings segmented controls. */
export const THEME_OPTIONS: { value: ThemeName; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'dark', label: 'Dark' },
]
