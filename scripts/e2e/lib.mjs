// Browser harness for scripted checks: system Chrome via puppeteer-core.
//
//   const server = await h.serve('dev')   // or 'preview' (needs `npm run build`)
//   const { browser, page } = await h.launch('ipad', server.url)
//   await h.openBookByTitle(page, '月と猫'); const [g] = await h.visibleGlyphs(page); await h.tap(page, g.sx, g.sy)
// The content document is in a closed-shadow iframe; in dev `window.__tsuzuri` exposes it
// (docs/development.md). tap/swipe coordinates are top-window.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

export const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ROOT = fileURLToPath(new URL('../../', import.meta.url))

const touch = { isMobile: true, hasTouch: true }
export const DEVICES = {
  'iphone-se': { width: 375, height: 667, deviceScaleFactor: 2, ...touch },
  iphone: { width: 393, height: 852, deviceScaleFactor: 3, ...touch },
  'iphone-landscape': { width: 852, height: 393, deviceScaleFactor: 3, ...touch, isLandscape: true },
  // iPad Pro 11" (M5) landscape; `ipad-1194` the older 11".
  ipad: { width: 1210, height: 834, deviceScaleFactor: 2, ...touch, isLandscape: true },
  'ipad-1194': { width: 1194, height: 834, deviceScaleFactor: 2, ...touch, isLandscape: true },
  'ipad-portrait': { width: 834, height: 1210, deviceScaleFactor: 2, ...touch },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2, isMobile: false, hasTouch: false },
}
const SAFARI_UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
}

/** Start `vite` (dev, base /) or `vite preview` (dist, base /epub/) and wait for its URL.
 *  Spawns the vite binary itself (not npx), so `close()` stops the server that listens.
 *  `VITE_LOG=1` echoes vite's output. */
export function serve(mode = 'dev', port = mode === 'dev' ? 5199 : 5299, { timeoutMs = 30000 } = {}) {
  const args = [...(mode === 'dev' ? [] : ['preview']), '--port', String(port), '--strictPort']
  const proc = spawn(`${ROOT}node_modules/.bin/vite`, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] })
  const url = `http://localhost:${port}${mode === 'dev' ? '/' : '/epub/'}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (proc.kill(), reject(new Error(`vite did not start within ${timeoutMs} ms`))), timeoutMs)
    if (process.env.VITE_LOG) proc.stdout.pipe(process.stdout) // e.g. a mid-run "optimized dependencies changed. reloading"
    proc.stdout.on('data', (d) => /Local:/.test(String(d)) && (clearTimeout(timer), resolve({ url, close: () => proc.kill() })))
    proc.on('error', (e) => (clearTimeout(timer), reject(e)))
    proc.on('exit', (code) => (clearTimeout(timer), reject(new Error(`vite exited ${code} (port ${port} in use?)`))))
  })
}

/** A fresh profile per launch (a first visit), unless `profile` names one under /tmp/tsz-prof,
 *  cloned on first use from `from` (null: empty; data belongs to the origin it was made on).
 *  Console errors/warnings and page errors are echoed and kept for `logs(page)`. */
export async function launch(device = 'ipad', url, { headless = true, profile, from = 'template' } = {}) {
  let userDataDir
  if (profile) {
    userDataDir = `/tmp/tsz-prof/${profile}`
    if (!fs.existsSync(userDataDir) && from) fs.cpSync(`/tmp/tsz-prof/${from}`, userDataDir, { recursive: true })
    fs.mkdirSync(userDataDir, { recursive: true })
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(`${userDataDir}/${f}`, { force: true })
  }
  const args = ['--no-first-run', '--no-default-browser-check', '--disable-features=Translate']
  const browser = await puppeteer.launch({ executablePath: CHROME, headless, userDataDir, protocolTimeout: 120_000, args })
  const page = (await browser.pages())[0] ?? (await browser.newPage())
  await setDevice(page, device)
  page.__logs = []
  const log = (line, echo) => (page.__logs.push(line), echo && console.log(line))
  page.on('console', (m) => log(`[console.${m.type()}] ${m.text()}`, ['error', 'warn'].includes(m.type())))
  page.on('pageerror', (e) => log(`[pageerror] ${e.message}`, true))
  if (url) await page.goto(url, { waitUntil: 'networkidle0' })
  return { browser, page }
}

/** Resize / rotate live (a DEVICES key or a viewport object). */
export async function setDevice(page, device) {
  const d = DEVICES[device] ?? device
  await page.setViewport(d)
  if (d.isMobile) await page.setUserAgent(Math.min(d.width, d.height) < 600 ? SAFARI_UA.iphone : SAFARI_UA.ipad)
}

export const logs = (page) => page.__logs
export const shot = (page, path) => (fs.mkdirSync(path.replace(/\/[^/]+$/, ''), { recursive: true }), page.screenshot({ path }))

export async function waitDoc(page, timeout = 60_000) {
  await page.waitForFunction(() => window.__tsuzuri?.doc?.body && window.__tsuzuri.controller, { timeout })
  await sleep(1200)
}

/** Open a shelf book by (partial) title — the shelf is most-recently-opened first. */
export async function openBookByTitle(page, title) {
  const find = (t) => [...document.querySelectorAll('button.card:not(.bundled-card)')].find((x) => x.textContent.includes(t))
  const ok = await page.waitForFunction(`!!(${find})(${JSON.stringify(title)})`, { timeout: 30_000 }).catch(() => null)
  if (!ok) throw new Error(`book not found: ${title}`)
  await page.evaluate(`(${find})(${JSON.stringify(title)}).click()`)
  await waitDoc(page)
}

/** The shelf's Included-books card titled exactly `title` (the card is aria-labelledby its
 *  cp-/ct-/cs- parts; ct- is the title), once it renders. */
export async function bundledCardByTitle(page, title, timeout = 60_000) {
  const handle = await page
    .waitForFunction((t) => [...document.querySelectorAll('button.bundled-card')].find((b) => b.querySelector('[id^="ct-"]')?.textContent === t), { timeout }, title)
    .catch(() => null)
  const el = handle?.asElement()
  if (!el) throw new Error(`bundled book not found: ${title}`)
  return el
}

/** On-screen Japanese glyphs of the current page: top-window centre (sx, sy), iframe-local (lx, ly). */
export function visibleGlyphs(page, max = 50) {
  return page.evaluate((max) => {
    const doc = window.__tsuzuri.doc
    const fr = doc.defaultView.frameElement.getBoundingClientRect()
    const out = []
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    const r = doc.createRange()
    for (let n; (n = walker.nextNode()) && out.length < max; ) {
      if (n.parentElement.closest('rt, .tsuzuri-en')) continue
      for (let i = 0; i < n.data.length && out.length < max; i++) {
        if (!/[぀-ヺー-ヿ一-鿿]/.test(n.data[i])) continue // word characters (not ・)
        r.setStart(n, i), r.setEnd(n, i + 1)
        const b = r.getBoundingClientRect()
        const [sx, sy] = [fr.left + b.left + b.width / 2, fr.top + b.top + b.height / 2]
        if (b.width && sx > 0 && sy > 0 && sx < innerWidth && sy < innerHeight)
          out.push({ ch: n.data[i], sx, sy, lx: b.left + b.width / 2, ly: b.top + b.height / 2 })
      }
    }
    return out
  }, max)
}

/** Synthetic touch on the content document at top-window (sx, sy): a tap, or a swipe of dx
 *  (dx > 0 = the finger moves right; in a vertical-rl book that advances). */
function pointer(page, sx, sy, dx, type) {
  return page.evaluate(
    async (sx, sy, dx, type) => {
      const doc = window.__tsuzuri.doc
      const fr = doc.defaultView.frameElement.getBoundingClientRect()
      const [x, y] = [sx - fr.left, sy - fr.top]
      const el = doc.elementFromPoint(x, y) ?? doc.body
      // screenX/Y too: swipes are measured in screen space (the iframe moves on a turn).
      const o = { bubbles: true, cancelable: true, composed: true, clientY: y, screenY: sy, isPrimary: true, pointerType: type, pointerId: 1, button: 0 }
      const at = (d) => ({ ...o, clientX: x + d, screenX: sx + d })
      const PE = doc.defaultView.PointerEvent
      el.dispatchEvent(new PE('pointerdown', at(0)))
      for (let i = 1; dx && i <= 6; i++) {
        await new Promise((r) => setTimeout(r, 16))
        doc.dispatchEvent(new PE('pointermove', at((dx * i) / 6)))
      }
      el.dispatchEvent(new PE('pointerup', at(dx)))
      if (!dx) el.dispatchEvent(new doc.defaultView.MouseEvent('click', { ...o, clientX: x }))
    },
    sx, sy, dx, type,
  )
}
export const tap = (page, sx, sy, type = 'touch') => pointer(page, sx, sy, 0, type)
export const swipe = (page, dx = -150, { sx, sy } = {}) =>
  pointer(page, sx ?? page.viewport().width / 2, sy ?? page.viewport().height / 2, dx, 'touch')

/** Real CDP touch, through the browser's input pipeline (and the iframe). */
export const realTap = (page, x, y) => page.touchscreen.tap(x, y)
export async function realSwipe(page, x0, y0, x1, y1, steps = 8) {
  await page.touchscreen.touchStart(x0, y0)
  for (let i = 1; i <= steps; i++) {
    await page.touchscreen.touchMove(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps)
    await sleep(16)
  }
  await page.touchscreen.touchEnd()
}

export function location(page) {
  return page.evaluate(() => {
    const l = window.__tsuzuri.controller?.view?.lastLocation
    return { fraction: l?.fraction, cfi: l?.cfi, section: l?.section?.current }
  })
}
