// The editor's video element reads a whole sample as a 206, and the browser keeps
// it that way. A new release then gives the same bytes another ETag, and the
// browser passes the server's 206 on to the installation of the new worker.
//   node web/test/offline-range.cjs [folder of a build]
const { chromium } = require('playwright')
const { createServer } = require('node:http')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { extname, join, resolve } = require('node:path')
const assert = require('node:assert/strict')

const dist = resolve(process.argv[2] || join(__dirname, '../dist'))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.jpg': 'image/jpeg',
  '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}
const [firstLine, ...code] = readFileSync(join(dist, 'offline.js'), 'utf8').split('\n')
const manifest = JSON.parse(firstLine.slice('const manifest='.length))

async function test() {
  let release = 'a'
  let workerThere = false
  const log = []
  const server = createServer((req, res) => {
    const url = req.url.split('?')[0]
    const path = url.slice('/mattcut/'.length) || 'index.html'
    const { range, 'if-none-match': known, 'if-range': ifRange, 'sec-fetch-dest': dest } = req.headers
    const end = (status, headers, body) => {
      log.push({ release, path, range, known, dest, status, answered: headers['content-range'] })
      res.writeHead(status, headers)
      res.end(body)
    }
    let bytes
    try {
      if (path === 'offline.js') {
        if (!workerThere) return end(404, {})
        const html = manifest.html.replace('<head>', `<head><meta name="test-release" content="${release}">`)
        bytes = Buffer.from(['const manifest=' + JSON.stringify({ ...manifest, build: 'test-' + release, html }), ...code].join('\n'))
      } else bytes = readFileSync(join(dist, path))
    } catch {
      return end(404, {})
    }
    // The same bytes have another ETag in another release.
    const etag = '"' + createHash('sha256').update(release).update(bytes).digest('hex') + '"'
    const headers = { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': 'private, no-cache', etag }
    const media = /^demo\/.+\.(mp4|wav)$/.test(path)
    if (media) headers['accept-ranges'] = 'bytes'
    if (known === etag) return end(304, headers)
    // A range is followed although If-None-Match did not fit.
    const asked = media && /^bytes=(\d+)-(\d*)$/.exec(range || '')
    if (asked && (!ifRange || ifRange === etag)) {
      const from = Number(asked[1])
      const to = asked[2] ? Math.min(Number(asked[2]), bytes.length - 1) : bytes.length - 1
      headers['content-range'] = `bytes ${from}-${to}/${bytes.length}`
      headers['content-length'] = to - from + 1
      return end(206, headers, bytes.subarray(from, to + 1))
    }
    headers['content-length'] = bytes.length
    end(200, headers, bytes)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const browser = await chromium.launch({ args: ['--mute-audio'] })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    const editor = () => page.locator('.filmstrip').first().waitFor()
    // The video element reads before there is a worker.
    await page.goto('http://127.0.0.1:' + server.address().port + '/mattcut/', { waitUntil: 'networkidle' })
    await editor()
    assert.ok(log.some((r) => r.dest === 'video' && r.status === 206), 'no video element read a sample')
    // The first release is stored.
    workerThere = true
    await page.reload({ waitUntil: 'networkidle' })
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    // The new release is online and the page is opened once. Its installation is
    // followed from the start, so that a second try cannot hide a failed one.
    release = 'b'
    await page.addInitScript(() => {
      window.installation = navigator.serviceWorker.getRegistration().then((registration) => new Promise((ok) => {
        const follow = () => {
          const worker = registration.installing || registration.waiting
          if (!worker) return
          const tell = () => ['activated', 'redundant'].includes(worker.state) && ok(worker.state)
          worker.addEventListener('statechange', tell)
          tell()
        }
        registration.addEventListener('updatefound', follow)
        follow()
        setTimeout(ok, 60_000, 'no end after 60 s')
      }))
    })
    await page.reload()
    const state = await page.evaluate(() => window.installation)
    const parts = log.filter((r) => r.release === 'b' && r.dest === 'empty' && r.status === 206)
    assert.ok(parts.length, 'the installation got no part of a file, so nothing was tested')
    assert.equal(state, 'activated', 'the new release was not installed, after a 206 for ' + parts[0].path)
    const missing = await page.evaluate(async (files) => {
      const cache = await caches.open('mattcut-static-test-b')
      const found = await Promise.all(files.map((file) => cache.match(file === 'index.html' ? '/mattcut/' : '/mattcut/' + file)))
      return files.filter((file, i) => found[i]?.status !== 200)
    }, manifest.files)
    assert.deepEqual(missing, [])
    await context.setOffline(true)
    await page.reload()
    await editor()
    assert.equal(await page.locator('meta[name="test-release"]').getAttribute('content'), 'b')
    console.log('A release with other ETags was stored whole at its first opening and opened offline')
  } finally {
    await browser.close()
    server.close()
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
