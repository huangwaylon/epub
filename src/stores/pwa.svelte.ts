/** Service-worker update state, surfaced to the UI as a gentle "update ready" toast. */
export const pwa = $state({ needRefresh: false, offlineReady: false, update: (): unknown => undefined })
