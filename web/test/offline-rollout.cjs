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
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.slice('/mattcut/'.length) || 'index.html'
    if (!url.pathname.startsWith('/mattcut/') || !/^[\w./-]+$/.test(path) || path.includes('..'))
      return res.writeHead(404).end()
    try {
      let bytes = readFileSync(resolve(dist, path))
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
    await page.goto('http://127.0.0.1:' + server.address().port + '/mattcut/')
    await page.locator('.filmstrip').first().waitFor()
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    assert.equal(servedOld, true)
    await page.context().setOffline(true)
    await page.reload()
    const script = await page.locator('script[type="module"]').first().getAttribute('src')
    assert.doesNotMatch(script, /priorbuild/)
    await page.locator('.filmstrip').first().waitFor({ timeout: 8000 })
    console.log('Offline reload kept the installed build during a mixed release')
  } finally {
    await browser.close()
    server.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
