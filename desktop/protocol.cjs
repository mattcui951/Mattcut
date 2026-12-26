const { createReadStream } = require('node:fs')
const { realpath, stat } = require('node:fs/promises')
const path = require('node:path')
const { Readable } = require('node:stream')

const scheme = 'mattcut'
const origin = `${scheme}://app`
const prefix = '/mattcut/'
const appURL = origin + prefix
const contentTypes = new Map(Object.entries({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}))
const securityPolicy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "connect-src 'self' blob:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ')

function matchesAppOrigin(raw) {
  const url = URL.parse(raw)
  return url?.protocol === `${scheme}:` && url.host === 'app' && !url.username && !url.password
}

function isAppPage(raw) {
  return matchesAppOrigin(raw) && [prefix, prefix + 'index.html'].includes(new URL(raw).pathname)
}

function canRequest(raw) {
  return matchesAppOrigin(raw) || raw.startsWith('blob:') || raw.startsWith('data:')
}

const permissions = new Set([
  'clipboard-sanitized-write', 'display-capture', 'fileSystem', 'fullscreen', 'media', 'persistent-storage',
])

/** What the page of the window may ask for. The hidden page for commands gets only its files. */
function allowsRequest(page, contents, permission, origin, isMainFrame, commandPage) {
  if (!contents || !isMainFrame || !matchesAppOrigin(origin)) return false
  if (contents === page) return permissions.has(permission)
  return contents === commandPage && permission === 'fileSystem'
}

/** Electron names no page when it asks whether a file or folder that was chosen may be used. */
function allowsCheck(page, contents, permission, origin, isMainFrame) {
  if (!contents) return permission === 'fileSystem' && matchesAppOrigin(origin)
  return allowsRequest(page, contents, permission, origin, isMainFrame)
}

function resourceParts(raw) {
  if (!matchesAppOrigin(raw)) return null
  const { pathname } = new URL(raw)
  if (!pathname.startsWith(prefix)) return null
  try {
    const parts = (pathname.slice(prefix.length) || 'index.html').split('/').map(decodeURIComponent)
    // Reject traversal, Windows device syntax, NTFS streams and Windows path normalization.
    return parts.every((part) => part && !part.startsWith('.') && !/[\s.]$|[\\/:\x00-\x1f]/u.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
      ? parts : null
  } catch {
    return null
  }
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header || '')
  if (!match) return null
  if (!size || (!match[1] && !match[2])) return false
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : false
}

async function createAssetHandler(root) {
  const resourceRoot = await realpath(root)
  return async (request) => {
    const headers = new Headers({
      'Content-Security-Policy': securityPolicy,
      'X-Content-Type-Options': 'nosniff',
    })
    const reply = (status, body = null) => new Response(body, { status, headers })
    if (!['GET', 'HEAD'].includes(request.method)) {
      headers.set('Allow', 'GET, HEAD')
      return reply(405)
    }
    const parts = resourceParts(request.url)
    if (!parts) return reply(404)
    let file, size
    try {
      file = await realpath(path.join(resourceRoot, ...parts))
      const relative = path.relative(resourceRoot, file)
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        return reply(404)
      }
      const metadata = await stat(file)
      if (!metadata.isFile()) return reply(404)
      size = metadata.size
    } catch {
      return reply(404)
    }
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Content-Type', contentTypes.get(path.extname(file).toLowerCase()) || 'application/octet-stream')
    const range = request.method === 'GET' && request.headers.has('Range')
      ? parseRange(request.headers.get('Range'), size)
      : null
    if (range === false) {
      headers.set('Content-Range', `bytes */${size}`)
      return reply(416)
    }
    if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    headers.set('Content-Length', String(range ? range.end - range.start + 1 : size))
    const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, range || undefined))
    return reply(range ? 206 : 200, body)
  }
}

module.exports = {
  appURL, scheme, permissions, matchesAppOrigin, isAppPage, canRequest, allowsRequest, allowsCheck, createAssetHandler,
}
