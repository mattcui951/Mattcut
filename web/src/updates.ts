// Each page keeps its current code and open project. A newer worker can stage
// the next session in the background without interrupting playback or export.
export const updateInterval = 30 * 60 * 1000
export const isDesktop = location.protocol === 'mattcut:'
export const releasePage = 'https://github.com/mattcui951/Mattcut/releases/latest'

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
