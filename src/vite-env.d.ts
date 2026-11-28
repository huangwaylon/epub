/// <reference types="svelte" />
/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/svelte" />
/// <reference types="vite-plugin-pwa/client" />

/** Build version (commit date + short SHA), injected by Vite's `define`. */
declare const __APP_VERSION__: string
/** `vite dev` runs with the dev service worker (PWA_DEV=1). */
declare const __PWA_DEV__: boolean
