// Scope is the editor directory only. Never intercept review, account, API,
// portable project, imported media, or unrelated requests of the site.
const root = self.registration.scope
const prefix = 'mattcut-static-'
const version = prefix + manifest.build
self.addEventListener('message', (event) => {
  if (event.data === 'mattcut:entry' && manifest.entry) event.ports[0]?.postMessage(manifest.entry)
})
const speech = 'mattcut-speech-3.8.1-tiny-v1'
const localModels = 'mattcut-local-models-campplus1-silero5-opus1'
const isModel = (path) =>
  /^(?:speakers\/(?:campplus-v1\.onnx\.[01]|silero-v5\.onnx|ort[\w.-]+\.(?:mjs|wasm))|translation\/(?:en-zh|zh-en)-v1\/(?:onnx\/)?[\w.-]+)$/.test(
    path,
  )
const files = new Set(manifest.files)
// A hosting policy can change without changing the worker's ETag. Fetch fresh
// headers when installing these entry points, while reusing cached model data.
const workerScripts = new Set(['speech/recognize.js', 'speakers/identify.js', 'translation/translate.js'])
const pathOf = (path) => new URL(path, root).href
const ask = (path, signal, cache = workerScripts.has(path) ? 'reload' : 'no-cache') =>
  fetch(pathOf(path), {
    cache,
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    signal,
  })
// Chromium runs three downloads of an installing worker at once. An answer that
// nobody reads keeps its place among them, and the next ones never begin.
const letGo = (res) => void res.body?.cancel().catch(() => {})
const requestAsset = async (path) => {
  let res = await ask(path)
  // The browser can answer with the part of a file that it kept from a range request.
  if (res.status === 206) {
    letGo(res)
    res = await ask(path, undefined, 'reload')
  }
  if (res.status !== 200) {
    letGo(res)
    throw Error('Static asset unavailable: ' + path)
  }
  return res
}

// Every sign-out stores a new random number here, and a private copy opens only
// while it carries the present one. No number yet counts as the empty text.
const sessions = 'mattcut-session'
const signOutKey = root + 'sign-out'
const stored = (url, cacheName) => caches.match(url, { cacheName })
const signOutNumber = async () => (await (await stored(signOutKey, sessions))?.text()) ?? ''
const changeNumber = async () =>
  (await caches.open(sessions)).put(signOutKey, new Response(crypto.randomUUID()))
// The site refused this browser. The number closes the copy even if a deletion
// fails, and the deletion closes it even if there is no room for the number.
async function closeCopies() {
  const changed = await changeNumber().then(() => true, () => false)
  try {
    const names = (await caches.keys()).filter((name) => name.startsWith(prefix))
    await Promise.allSettled(names.map((name) => caches.delete(name)))
  } finally {
    if (!changed) await changeNumber()
  }
}

// The site sets the end of a session by its own clock. Its difference to the
// clock of this computer is kept with the copy.
const clockOf = (response) => {
  const now = Date.parse(response.headers.get('Date'))
  return Number.isFinite(now) ? now - Date.now() : 0
}
const validSession = (response, clock) =>
  Number(response.headers.get('X-MattCut-Session-Until')) > Date.now() + clock

/** The editor page of this release, if its copy is complete and may be opened. */
async function usableCopy() {
  const page = await stored(root, version)
  if (!page) return
  if (manifest.privateSite) {
    if ((page.headers.get('X-MattCut-Sign-Out') ?? '') !== (await signOutNumber())) return
    if (!validSession(page, Number(page.headers.get('X-MattCut-Clock')) || 0)) return
  }
  return (await hasEveryFile()) ? page : undefined
}
const hasEveryFile = async () =>
  (
    await Promise.all(manifest.files.map((path) => stored(path === 'index.html' ? root : pathOf(path), version)))
  ).every(Boolean)

// A sign-out waits for this request, so that it meets either no session or a
// number that is no longer the present one. It must not wait for long.
const requestPrivateEditor = () =>
  navigator.locks.request(sessions, { mode: 'shared' }, async () => {
    const number = await signOutNumber()
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), 10_000)
    try {
      return { number, page: await ask('', limit.signal) }
    } finally {
      clearTimeout(timer)
    }
  })

/** Stores this release. After any failure nothing of it stays, unless its copy was usable before. */
const fillCopy = (options) =>
  navigator.locks.request('mattcut-copy', options, async (lock) => {
    if (!lock) return
    // Opened before the number is read. A sign-out from here on takes the name
    // from this cache, and nothing below can bring it back.
    const cache = await caches.open(version)
    const usable = await usableCopy()
    try {
      let page, number
      if (manifest.privateSite) {
        ;({ page, number } = await requestPrivateEditor())
        letGo(page)
        if (page.status === 401) await closeCopies()
        if (page.status !== 200 || !validSession(page, clockOf(page)))
          throw Error('Sign in to cache the private editor.')
      }
      const clock = page && clockOf(page)
      const queue = manifest.files.filter((path) => path !== 'index.html')
      let failure
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (queue.length && !failure) {
            const path = queue.shift()
            try {
              await cache.put(pathOf(path), await requestAsset(path))
            } catch (error) {
              failure ??= error
            }
          }
        }),
      )
      if (failure) throw failure
      if (!page) {
        page = await requestAsset('')
        letGo(page)
      }
      // Preserve the host's security policy but always reference this release's bundles.
      const headers = new Headers(page.headers)
      for (const name of ['content-encoding', 'content-length', 'etag', 'last-modified', 'vary'])
        headers.delete(name)
      headers.set('Content-Type', 'text/html; charset=utf-8')
      if (manifest.privateSite) {
        headers.set('X-MattCut-Sign-Out', number)
        headers.set('X-MattCut-Clock', String(clock))
      }
      await cache.put(root, new Response(manifest.html, { headers }))
      if (
        !(await hasEveryFile()) ||
        (manifest.privateSite && (await signOutNumber()) !== number)
      )
        throw Error('The offline copy is not complete.')
    } catch (error) {
      if (!usable) await caches.delete(version)
      throw error
    }
  })
self.addEventListener('install', (event) =>
  event.waitUntil(fillCopy({}).then(() => self.skipWaiting())),
)
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      const keys = await caches.keys()
      await Promise.all(
        keys.filter((k) => k.startsWith(prefix) && k !== version).map((k) => caches.delete(k)),
      )
    })(),
  ),
)
async function cachedAsset(request, path) {
  const url = pathOf(path)
  const name = isModel(path)
    ? localModels
    : path.startsWith('speech/') && path !== 'speech/recognize.js'
      ? speech
      : version
  let response
  if (manifest.privateSite && name === version) {
    // Another tab may have signed out. A single file must not bring the copy back.
    response = (await stored(url, version)) ?? (await requestAsset(path))
  } else {
    const cache = await caches.open(name)
    response = await cache.match(url)
    if (!response) {
      response = await requestAsset(path)
      try {
        await cache.put(url, response.clone())
      } catch {
        /* Storage full. Serve the online response. */
      }
    }
  }
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('Range') || '')
  if (!range || !path.startsWith('demo/')) return response
  const body = await response.arrayBuffer()
  const start = Number(range[1]),
    end = range[2] ? Math.min(Number(range[2]), body.byteLength - 1) : body.byteLength - 1
  if (start > end)
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + body.byteLength } })
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': response.headers.get('Content-Type'),
      'Accept-Ranges': 'bytes',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + body.byteLength,
      'Content-Length': String(end - start + 1),
    },
  })
}
const unavailable = () =>
  new Response('Connect to the internet and reopen MattCut to sign in.', {
    status: 503, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
  })
async function openEditor(req) {
  try {
    const live = await fetch(req)
    if (live.ok) return live
  } catch {
    // No network.
  }
  return (await (await caches.open(version)).match(root)) ?? unavailable()
}
// The private site authenticates every online navigation. Its answer always
// counts, also a denial. The copy stands in only for a site that cannot be
// reached or stays silent, until the session's server-issued expiry time.
async function openPrivateEditor(event) {
  const live = fetch(event.request)
  event.waitUntil(live.then(followAnswer).catch(() => {}))
  let timer
  const silence = new Promise((resolve) => (timer = setTimeout(resolve, 4000)))
  try {
    const answer = await Promise.race([live, silence])
    if (answer) return answer
  } catch {
    // No network.
  } finally {
    clearTimeout(timer)
  }
  return (await usableCopy().catch(() => {})) ?? live.catch(unavailable)
}
async function followAnswer(live) {
  if (live.status === 401) await closeCopies()
  else if (live.status === 200 && validSession(live, clockOf(live)) && !(await usableCopy()))
    await fillCopy({ ifAvailable: true })
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET' || !req.url.startsWith(root)) return
  const path = req.url.slice(root.length).split('?')[0]
  if (!path && req.mode === 'navigate') {
    event.respondWith(manifest.privateSite ? openPrivateEditor(event) : openEditor(req))
    return
  }
  // Opening a file URL directly must go through the site's session check.
  if (manifest.privateSite && req.mode === 'navigate') return
  if (
    !files.has(path) &&
    !isModel(path) &&
    !/^speech\/(?:recognize\.js|(?:tiny-v1|base-v1|runtime)\/(?:onnx\/)?[\w.-]+)$/.test(path)
  )
    return
  event.respondWith(cachedAsset(req, path).catch(() => fetch(req)))
})
