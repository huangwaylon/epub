import { onDictStatus, phaseOf, type DictPhase, type DictStatus } from '../services/jp/dictdb'

/** Reactive status of the offline Japanese dictionary (download + readiness), mirrored
 *  from dictdb. */
export const dict = $state<
  DictStatus & {
    /** The single lookup gate: installed and not mid-download (a first download reports
     *  `state: 'ok'` before its data is in). */
    ready: boolean
  }
>({ state: 'init', updating: false, progress: 0, warming: false, ready: false })

onDictStatus((s) => {
  Object.assign(dict, { error: undefined }, s, { ready: s.state === 'ok' && !s.updating })
})

/** One status value for UI copy; reactive in a template / `$derived`. */
export function dictPhase(): DictPhase {
  return phaseOf(dict)
}
