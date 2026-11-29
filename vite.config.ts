import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { VitePWA } from 'vite-plugin-pwa'

// `__APP_VERSION__` (commit date · short SHA) for the Settings "About" row.
function appVersion(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD').toString().trim()
    const date = execSync('git log -1 --format=%cs').toString().trim() // YYYY-MM-DD
    return `${date} · ${sha}`
  } catch {
    return 'dev'
  }
}

export default defineConfig(({ command, isPreview }) => {
  // GitHub Pages project site (https://<user>.github.io/epub/).
  // `vite preview` runs as command 'serve'; it must use the build's base to serve dist/.
  const base = command === 'build' || isPreview ? '/epub/' : '/'
  // Swap in our kuromoji dictionary loader. The regex matches the whole specifier so it
  // also pre-empts the package's `browser` field.
  const kuromojiLoader = fileURLToPath(new URL('./src/services/jp/kuromojiLoader.cjs', import.meta.url))
  const isLoader = (s: string) => /loader\/(?:Node|Browser)DictionaryLoader(?:\.js)?$/.test(s)
  return {
    base,
    define: {
      __APP_VERSION__: JSON.stringify(appVersion()),
      __PWA_DEV__: JSON.stringify(process.env.PWA_DEV === '1'),
    },
    resolve: {
      alias: [
        { find: /^.*\/loader\/(?:Node|Browser)DictionaryLoader(?:\.js)?$/, replacement: kuromojiLoader },
      ],
    },
    optimizeDeps: {
      // The dev prebundle ignores resolve.alias for a dep's internals, so alias here too.
      rolldownOptions: {
        plugins: [
          {
            name: 'kuromoji-loader-alias',
            resolveId(source: string) {
              return isLoader(source) ? kuromojiLoader : null
            },
          },
        ],
      },
    },
    plugins: [
      svelte(),
      VitePWA({
        registerType: 'prompt',
        // Read by the OS at install only; don't precache.
        includeManifestIcons: false,
        manifest: {
          name: 'Tsuzuri — Japanese Reader',
          short_name: 'Tsuzuri',
          description: 'A clean, paginated EPUB reader for Japanese books, with built-in offline dictionary lookup.',
          lang: 'en',
          display: 'standalone',
          orientation: 'any',
          background_color: '#f6f3ec',
          theme_color: '#f6f3ec',
          start_url: base,
          scope: base,
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // Control the first-visit page too, so the IPADIC dict fetched in that session is
          // runtime-cached. Updates still wait for the prompt (no skipWaiting mid-read).
          clientsClaim: true,
          // App shell, plus the bundled-book catalog and its cover thumbnails (~170 KB) so the
          // shelf lists them offline. Manifest icons and splash screens are fetched by the OS
          // at install; the bundled EPUBs are downloaded on request (runtime route below).
          globPatterns: [
            '**/*.{js,css,html}',
            'favicon.svg',
            'icons/apple-touch-icon-180.png',
            'books/catalog.json',
            'books/*.webp',
          ],
          // The IPADIC dict is runtime-cached (below). The foliate loaders are unreachable
          // (EPUB only, no TTS/search; fflate is MOBI's); the `foliate-` prefix comes from
          // chunkFileNames.
          globIgnores: ['**/kuromoji/**', 'assets/foliate-{mobi,fflate,fb2,comic-book,tts,search}-*.js'],
          navigateFallback: `${base}index.html`,
          cleanupOutdatedCaches: true,
          // Deliberately NO expiration (age or maxEntries): the dict is an all-or-nothing
          // shard set, and evicting one shard leaves a partial dict that builds no trie.
          runtimeCaching: [
            {
              // Bundled EPUBs: the bytes are stored in OPFS by importEpub, so a Cache API copy
              // would only double the storage. Offline, the fetch fails and the shelf says so.
              urlPattern: /\/books\/[^/]+\.epub$/,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /\/kuromoji\/dict\/.*\.dat\.gz$/,
              handler: 'CacheFirst',
              options: {
                // Bump with the dict contents; keep in sync with IPADIC_CACHE (jp/ipadic.ts).
                cacheName: 'kuromoji-ipadic-v2',
                cacheableResponse: { statuses: [200] }, // same-origin: never opaque
              },
            },
          ],
        },
        devOptions: {
          // SW in `vite dev` only with PWA_DEV=1 (on-device install/offline testing).
          enabled: process.env.PWA_DEV === '1',
          type: 'module',
        },
      }),
    ],
    build: {
      rolldownOptions: {
        output: {
          // Prefix foliate chunks so globIgnores above can't match an app chunk.
          chunkFileNames(chunk) {
            const foliate = (id: string) => id.includes('/vendor/foliate-js/')
            const isFoliate = chunk.facadeModuleId
              ? foliate(chunk.facadeModuleId)
              : chunk.moduleIds.length > 0 && chunk.moduleIds.every(foliate)
            return isFoliate ? 'assets/foliate-[name]-[hash].js' : 'assets/[name]-[hash].js'
          },
        },
      },
    },
    server: {
      host: true, // expose on LAN for on-device iOS testing
    },
    worker: {
      format: 'es',
    },
  }
})
