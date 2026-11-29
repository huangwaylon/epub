/** "Click" with a mouse/trackpad as the primary pointer, else "Tap" — for pointer-aware copy. */
export function tapVerb(): 'Click' | 'Tap' {
  return typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches ? 'Click' : 'Tap'
}
