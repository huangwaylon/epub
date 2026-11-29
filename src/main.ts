import { mount } from 'svelte'
import { registerSW } from 'virtual:pwa-register'
import './app.css'
import App from './App.svelte'
import { initSettings } from './stores/settings.svelte'
import { rememberRouteForReload, validateRestoredRoute } from './stores/nav.svelte'
import { pwa } from './stores/pwa.svelte'
import { getBookMeta } from './services/storage/db'
import { requestPersistence } from './services/storage/persist'
import { initViewport } from './services/viewport'

void initSettings()
initViewport()
void validateRestoredRoute(async (id) => !!(await getBookMeta(id)))
void requestPersistence()

const updateSW = registerSW({
  onNeedRefresh() {
    pwa.needRefresh = true
    pwa.update = () => (rememberRouteForReload(), updateSW(true))
  },
  onOfflineReady: () => void (pwa.offlineReady = true),
  // A resumed iOS PWA rarely navigates, so check for updates on foreground, at most hourly.
  onRegisteredSW(_url, registration) {
    let lastCheck = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (!registration || document.hidden || !navigator.onLine || Date.now() - lastCheck < 3_600_000) return
      lastCheck = Date.now()
      void registration.update().catch(() => {})
    })
  },
})

// A dev SW left by an earlier `PWA_DEV=1 vite dev` would keep serving stale HTML.
if (import.meta.env.DEV && !__PWA_DEV__)
  void navigator.serviceWorker?.getRegistrations().then((rs) => rs.forEach((r) => void r.unregister()))

// cleanupOutdatedCaches only prunes precaches, so drop the superseded runtime dict cache here.
if ('caches' in window) void caches.delete('kuromoji-ipadic').catch(() => {})

// Re-fill the offline IPADIC cache if the dictionary is installed (deferred, off the shelf's path).
setTimeout(() => {
  if (!navigator.onLine || !('caches' in window)) return
  import('./services/jp/dictdb').then(async (m) => (await m.isDictReady()) && m.cacheIpadic()).catch(() => {})
}, 4000)

export default mount(App, { target: document.getElementById('app')! })
