import { isDesktop } from './popover'

// Each page keeps its current code and open project. A newer worker can stage
// the next session in the background without interrupting playback or export.
export const updateInterval = 30 * 60 * 1000
export { isDesktop }
export const privateSite = !!document.querySelector('meta[name="mattcut-access"][content="private"]')
export const releasePage = 'https://github.com/mattcui951/Mattcut/releases/latest'

// The offline copy carries the number of the last sign-out and opens only while
// it is the present one. offline-worker.js reads the same entry.
const sessions = 'mattcut-session'
const signOutKey = '/mattcut/sign-out'
const signOutNumber = async () =>
  (await (await caches.match(signOutKey, { cacheName: sessions }))?.text()) ?? ''
const storeNumber = async (number: string) =>
  (await caches.open(sessions)).put(signOutKey, new Response(number))

async function endSession() {
  const number = crypto.randomUUID()
  let old: string | undefined
  try {
    const present = await signOutNumber()
    await storeNumber(number)
    old = present
  } catch {
    // Storage is full or denied. The deletion below closes the copy by itself.
  }
  try {
    const result = await fetch('/mattcut/api/logout', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    })
    if (!result.ok) throw Error('Could not sign out. Check your connection and try again.')
  } catch (error) {
    // Still signed in, so the copy may open again, unless the site has refused
    // this browser meanwhile and the worker stored a number of its own.
    if (old !== undefined && (await signOutNumber().catch(() => '')) === number)
      await storeNumber(old).catch(() => {})
    throw error
  }
  try {
    const copies = (await caches.keys()).filter((name) => name.startsWith('mattcut-static-'))
    await Promise.allSettled(copies.map((name) => caches.delete(name)))
  } catch {
    // The number alone keeps the copy closed.
  }
  if (old === undefined) await storeNumber(number).catch(() => {})
}

/** `leaving` is called right before the page goes. */
export async function signOut(leaving = () => {}) {
  // Without locks there is no offline worker either. Both need a secure page.
  await (navigator.locks ? navigator.locks.request(sessions, endSession) : endSession())
  try {
    localStorage.setItem('mattcut-logout', String(Date.now()))
  } catch {
    // A browser can deny local storage even when session cookies are enabled.
  }
  leaving()
  location.replace(location.href)
}

/** What this tab has to finish before it reloads because another one has logged out. */
let finish = async (): Promise<unknown> => undefined
export const beforeReload = (work: typeof finish) => { finish = work }

let registration: ServiceWorkerRegistration | undefined
let pending: Promise<void> | undefined
let lastCheck = 0
let hasUpdate = false
const events = new EventTarget()
export function subscribeUpdates(fn: () => void) {
  events.addEventListener('update', fn)
  return () => events.removeEventListener('update', fn)
}
export const updateReady = () => hasUpdate

function installed() {
  // Compare against the actual page, including a newly opened tab upgrading
  // from an old service worker. A first installation is not an update.
  const worker = navigator.serviceWorker.controller
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  if (!worker || !script) return
  const channel = new MessageChannel()
  const timer = window.setTimeout(() => channel.port1.close(), 5000)
  channel.port1.onmessage = ({ data }) => {
    clearTimeout(timer)
    channel.port1.close()
    if (worker !== navigator.serviceWorker.controller || typeof data !== 'string') return
    hasUpdate = data !== new URL(script.src).pathname
    events.dispatchEvent(new Event('update'))
  }
  worker.postMessage('mattcut:entry', [channel.port2])
}

export function checkForUpdates() {
  if (pending) return pending
  lastCheck = Date.now()
  pending = (async () => {
    if (!('serviceWorker' in navigator) || isDesktop || !import.meta.env.PROD) return
    if (registration) await registration.update()
    else
      registration = await navigator.serviceWorker.register('/mattcut/offline.js', {
        scope: '/mattcut/',
        updateViaCache: 'none',
      })
  })().finally(() => {
    pending = undefined
  })
  return pending
}
export function monitorUpdates() {
  if (privateSite) {
    window.addEventListener('storage', (event) => {
      if (event.key === 'mattcut-logout') void finish().then(() => location.reload())
    })
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) location.reload()
    })
  }
  if (!import.meta.env.PROD || isDesktop || !('serviceWorker' in navigator)) return
  const check = () => void checkForUpdates().catch(() => {})
  const resume = () => {
    if (!document.hidden && Date.now() - lastCheck >= updateInterval) check()
  }
  navigator.serviceWorker.addEventListener('controllerchange', installed)
  window.addEventListener('online', check)
  document.addEventListener('visibilitychange', resume)
  window.setInterval(check, updateInterval)
  check()
}
