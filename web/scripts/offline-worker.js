// Scope is the editor directory only. Never intercept review, account, API,
// portable project, imported media, or unrelated Tonalette requests.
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
const requestAsset = async (path) => {
  const res = await fetch(pathOf(path), {
    cache: workerScripts.has(path) ? 'reload' : 'no-cache',
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
  })
  if (res.status !== 200) throw Error('Static asset unavailable: ' + path)
  return res
}
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version)
      const queue = manifest.files.slice()
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (queue.length) {
            const path = queue.shift()
            const url = path === 'index.html' ? root : pathOf(path)
            const res = await requestAsset(path === 'index.html' ? '' : path)
            if (path === 'index.html') {
              if (manifest.privateSite && !validSession(res))
                throw Error('Sign in to cache the private editor.')
              // Preserve the host's security policy but always reference this release's bundles.
              const headers = new Headers(res.headers)
              for (const name of ['content-encoding', 'content-length', 'etag', 'last-modified', 'vary'])
                headers.delete(name)
              headers.set('Content-Type', 'text/html; charset=utf-8')
              await cache.put(url, new Response(manifest.html, { headers }))
            } else await cache.put(url, res)
          }
        }),
      )
      await self.skipWaiting()
    })(),
  ),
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
  const cache = await caches.open(
    isModel(path)
      ? localModels
      : path.startsWith('speech/') && path !== 'speech/recognize.js'
        ? speech
        : version,
  )
  let response = await cache.match(url)
  if (!response) {
    response = await requestAsset(path)
    try {
      await cache.put(url, response.clone())
    } catch {
      /* Storage full. Serve the online response. */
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
// The private site authenticates every online navigation. Only an authenticated
// install may reopen offline, and only until its server-issued expiry time.
const validSession = (response) =>
  Number(response?.headers.get('X-MattCut-Session-Until')) > Date.now()
async function openEditor(req) {
  try {
    const live = await fetch(req)
    if (manifest.privateSite || live.ok) return live
  } catch {
    // No network. A denial from the site must never fall back to cache.
  }
  const cached = await (await caches.open(version)).match(root)
  if (cached && (!manifest.privateSite || validSession(cached))) return cached
  return new Response('Connect to the internet and reopen MattCut to sign in.', {
    status: 503, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
  })
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET' || !req.url.startsWith(root)) return
  const path = req.url.slice(root.length).split('?')[0]
  if (!path && req.mode === 'navigate') {
    event.respondWith(openEditor(req))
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
