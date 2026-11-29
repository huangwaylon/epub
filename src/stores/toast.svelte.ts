// One toast at a time. A replaced toast's `onexpire` still runs, so a deferred delete
// behind a replaced "Undo" is committed, never lost. A plain (action-less) toast never cuts
// a live Undo short: it waits in a one-slot queue (latest wins) and shows once the Undo settles.
export interface ToastSpec {
  message: string
  action?: { label: string; run: () => void }
  duration?: number // ms; default 2.4 s, 5 s with an action
  onexpire?: () => void // left without taking the action (timeout, replace, dismiss)
}

export type UndoNoun = 'highlight' | 'bookmark' | 'book'

type Live = ToastSpec & { id: number }

export const toast = $state<{ current: Live | null }>({ current: null })

const UNDO_MS = 5000

let nextId = 1
let timer: ReturnType<typeof setTimeout> | undefined
// The live undo batch (module-level: functions stay out of reactive state).
let undo: { id: number; noun: UndoNoun; restores: (() => void | Promise<void>)[]; expiries: (() => void)[] } | null = null
let waiting: Live | null = null

function present(t: Live) {
  toast.current = t
  clearTimeout(timer)
  timer = setTimeout(() => settle(false), t.duration ?? (t.action ? UNDO_MS : 2400))
}

/** `next` replaces the toast; without one, a waiting plain toast takes its place. */
function settle(took: boolean, next?: Live) {
  const t = toast.current
  if (t) {
    clearTimeout(timer)
    undo = null
    toast.current = null
    if (!took) t.onexpire?.()
  }
  if (!next && waiting) [next, waiting] = [waiting, null]
  if (next) present(next)
}

export function showToast(spec: ToastSpec): number {
  const live = { ...spec, id: nextId++ }
  if (!spec.action && undo && undo.id === toast.current?.id) waiting = live
  else settle(false, live)
  return live.id
}

function undoMessage(noun: UndoNoun, n: number): string {
  const verb = noun === 'book' ? 'removed' : 'deleted'
  return n === 1 ? `${noun[0].toUpperCase()}${noun.slice(1)} ${verb}` : `${n} ${noun}s ${verb}`
}

// "Highlight deleted · Undo". A same-noun delete merges in ("2 highlights deleted", one Undo,
// timer restarts); a different noun replaces it, committing the old batch.
export function showUndo(o: { noun: UndoNoun; restore: () => void | Promise<void>; onexpire?: () => void }): void {
  const t = toast.current
  if (t && undo?.id === t.id && undo.noun === o.noun) {
    undo.restores.push(o.restore)
    if (o.onexpire) undo.expiries.push(o.onexpire)
    t.message = undoMessage(o.noun, undo.restores.length)
    present(t)
    return
  }
  const batch = { id: 0, noun: o.noun, restores: [o.restore], expiries: o.onexpire ? [o.onexpire] : [] }
  const run = (fns: (() => unknown)[]) =>
    fns.forEach((fn) => void (async () => fn())().catch((err) => console.warn('Undo toast callback failed', err)))
  batch.id = showToast({
    message: undoMessage(o.noun, 1),
    action: { label: 'Undo', run: () => run(batch.restores) },
    duration: UNDO_MS,
    onexpire: () => run(batch.expiries),
  })
  undo = batch
}

export function actOnToast(): void {
  const t = toast.current
  if (!t?.action) return
  settle(true)
  t.action.run()
}

export const dismissToast = (): void => settle(false)

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (!!el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''))
}

/** Cmd/Ctrl+Z takes the live Undo (outside text fields). True when it acted. */
export function undoFromKeyboard(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return false
  if (toast.current?.action?.label !== 'Undo' || isEditable(e.target)) return false
  e.preventDefault()
  actOnToast()
  return true
}
