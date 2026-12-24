import { isDesktop } from './popover'

// Each page keeps its current code and open project. A newer worker can stage
// the next session in the background without interrupting playback or export.
export const updateInterval = 30 * 60 * 1000
export { isDesktop }
export const privateSite = !!document.querySelector('meta[name="mattcut-access"][content="private"]')
export const releasePage = 'https://github.com/mattcui951/Mattcut/releases/latest'

export async function signOut() {
  const result = await fetch('/mattcut/api/logout', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  })
  if (!result.ok) throw Error('Could not sign out. Check your connection and try again.')
  try {
    localStorage.setItem('mattcut-logout', String(Date.now()))
  } catch {
    // A browser can deny local storage even when session cookies are enabled.
  }
  location.replace(location.href)
}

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
      if (event.key === 'mattcut-logout') location.reload()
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
