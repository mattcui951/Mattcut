// A CDN can return the preceding HTML release during service worker installation.
// The offline page must use the same hashed modules as the worker that cached it.
const { chromium } = require('playwright')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const { resolve, extname } = require('node:path')
const assert = require('node:assert/strict')
const dist = resolve(__dirname, '../dist')
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
}
async function test() {
  let servedOld = false
  let next = false
  const workers = ['speech/recognize.js', 'speakers/identify.js', 'translation/translate.js']
  let oldPolicy = true
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.slice('/mattcut/'.length) || 'index.html'
    if (!url.pathname.startsWith('/mattcut/') || !/^[\w./-]+$/.test(path) || path.includes('..'))
      return res.writeHead(404).end()
    try {
      if (path === 'before-update') {
        res.writeHead(200, { 'content-type': 'text/html' })
        return res.end('<title>Previous release</title>')
      }
      let bytes = readFileSync(resolve(dist, path))
      if (next && path === 'offline.js') {
        const [first, ...code] = bytes.toString().split('\n')
        const manifest = JSON.parse(first.slice('const manifest='.length))
        manifest.entry = '/mattcut/assets/index-next.js'
        manifest.build += 'next'
        bytes = Buffer.from(['const manifest=' + JSON.stringify(manifest), ...code].join('\n'))
      }
      if (workers.includes(path)) {
        // Same worker bytes, new hosting policy. A 304 can preserve the old header.
        if (req.headers['if-none-match'] === '"unchanged"') {
          res.writeHead(304)
          return res.end()
        }
        res.writeHead(200, {
          'content-type': types['.js'],
          etag: '"unchanged"',
          'cache-control': 'no-cache',
          'content-security-policy': oldPolicy ? "worker-src 'none'" : "worker-src 'self'",
        })
        return res.end(bytes)
      }
      if (path === 'index.html' && req.headers['sec-fetch-mode'] !== 'navigate') {
        bytes = Buffer.from(
          bytes.toString().replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-priorbuild.js'),
        )
        servedOld = true
      }
      res.writeHead(200, {
        'content-type': types[extname(path)] || 'application/octet-stream',
        'cache-control': 'no-store',
      })
      res.end(bytes)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const original = window.setInterval
      window.setInterval = (fn, delay, ...args) => {
        if (delay === 30 * 60 * 1000) window.pollEditor = fn
        return original(fn, delay, ...args)
      }
    })
    const base = 'http://127.0.0.1:' + server.address().port + '/mattcut/'
    const policies = () =>
      page.evaluate(
        (paths) =>
          Promise.all(paths.map(async (path) => (await fetch(path)).headers.get('content-security-policy'))),
        workers,
      )
    await page.goto(base + 'before-update')
    assert.deepEqual(
      await policies(),
      workers.map(() => "worker-src 'none'"),
    )
    oldPolicy = false
    await page.goto(base)
    await page.locator('.filmstrip').first().waitFor()
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    assert.equal(servedOld, true)
    await page.context().setOffline(true)
    await page.reload()
    const script = await page.locator('script[type="module"]').first().getAttribute('src')
    assert.doesNotMatch(script, /priorbuild/)
    await page.locator('.filmstrip').first().waitFor({ timeout: 8000 })
    assert.deepEqual(
      await policies(),
      workers.map(() => "worker-src 'self'"),
    )
    await page.context().setOffline(false)
    await page.waitForFunction(() => navigator.onLine && !!window.pollEditor)
    await page.evaluate(() => navigator.serviceWorker.ready.then((worker) => worker.update()).then(() => true))
    const button = page.getByRole('button', { name: 'Update ready' })
    assert.equal(await button.count(), 0)
    next = true
    await page.evaluate(() => {
      window.openEdit = document.querySelector('.filmstrip')
      window.pollEditor()
    })
    await button.waitFor()
    assert.ok(await page.evaluate(() => window.openEdit?.isConnected))
    await button.click()
    await page.getByRole('button', { name: 'Reload editor' }).waitFor()
    console.log('30-minute callback detected a staged update without restarting the open edit.')
    console.log(
      'Offline reload kept the installed build and refreshed worker policies during a mixed release',
    )
  } finally {
    await browser.close()
    server.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
