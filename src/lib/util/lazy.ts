/**
 * Memoised async loader (lazy chunks). A rejection is not cached, so the next call retries
 * (offline, or a stale post-deploy chunk name).
 */
export function lazy<T>(loader: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined
  return () =>
    (p ??= loader().catch((err) => {
      p = undefined
      throw err
    }))
}
