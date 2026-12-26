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
// A page that loads index.html adds it to the copy. The browser can lose the
// worker and keep the caches. The same release must then install over them.
async function sameReleaseAgain(page, script, installations) {
  await page.context().setOffline(false)
  await page.waitForFunction(() => navigator.onLine)
  const copies = () =>
    page.evaluate(async () => {
      const names = (await caches.keys()).filter((name) => name.startsWith('mattcut-static-'))
      return Promise.all(
        names.map(async (name) => {
          const requests = await (await caches.open(name)).keys()
          return { name, extra: requests.some(({ url }) => new URL(url).pathname === '/mattcut/index.html') }
        }),
      )
    })
  assert.equal(await page.evaluate(async () => (await fetch('index.html')).status), 200)
  const before = await copies()
  assert.equal(before.length, 1)
  assert.equal(before[0].extra, true, 'index.html was not added to the copy')
  // Follows the installation from its first moment, because a failed one leaves no trace.
  await page.addInitScript(() => {
    const container = navigator.serviceWorker
    const register = container.register.bind(container)
    window.installation = new Promise((resolve) => {
      container.register = async (...args) => {
        try {
          const registration = await register(...args)
          const worker = registration.installing || registration.waiting || registration.active
          const tell = () => {
            if (!worker || worker.state === 'redundant') resolve('failed')
            else if (worker.state === 'activated') resolve('activated')
          }
          worker?.addEventListener('statechange', tell)
          tell()
          return registration
        } catch (error) {
          resolve(String(error))
          throw error
        }
      }
    })
  })
  const count = installations()
  assert.equal(
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).unregister()),
    true,
  )
  await page.reload()
  const result = await page.evaluate(() =>
    Promise.race([window.installation, new Promise((ok) => setTimeout(ok, 30_000, 'no end after 30 s'))]),
  )
  assert.equal(result, 'activated', 'The same release was not installed again: ' + result)
  assert.equal(installations(), count + 1, 'The old worker came back without a new installation')
  assert.deepEqual((await copies()).map(({ name }) => name), [before[0].name])
  await page.context().setOffline(true)
  await page.reload()
  await page.locator('.filmstrip').first().waitFor({ timeout: 8000 })
  assert.equal(await page.locator('script[type="module"]').first().getAttribute('src'), script)
  console.log('The same release installed again over its copy with index.html and opened offline')
}
async function test() {
  let servedOld = false
  let next = false
  let installations = 0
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
      // Only an installation asks for the editor page without navigating to it.
      if (url.pathname === '/mattcut/' && req.headers['sec-fetch-mode'] !== 'navigate') installations++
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
  const browser = await chromium.launch()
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
    await sameReleaseAgain(page, script, () => installations)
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
