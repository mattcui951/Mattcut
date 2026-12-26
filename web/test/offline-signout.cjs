// Signing out of the version with a password must leave no program file in the
// browser, whatever the offline worker is doing at that moment.
//   node web/test/offline-signout.cjs [folder of a build] [part of a name]
// A small password server stands in for the site. It holds, refuses or never
// answers single requests itself, so nothing here intercepts them on the way.
const { chromium } = require('playwright')
const { createServer } = require('node:http')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { extname, join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const { refuseWindow } = require('../../e2e/full-browser.cjs')

refuseWindow(process.argv, process.env)
const dist = resolve(process.argv[2] || join(__dirname, '../dist'))
const only = process.argv[3] || ''
const launchOptions = { headless: true, args: ['--mute-audio'] }
const password = 'made-up password'
const day = 86_400_000
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.jpg': 'image/jpeg',
  '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}
const html = readFileSync(join(dist, 'index.html'), 'utf8')
const [firstLine, ...workerCode] = readFileSync(join(dist, 'offline.js'), 'utf8').split('\n')
const manifest = JSON.parse(firstLine.slice('const manifest='.length))

const privateMark = '<meta name="mattcut-access" content="private">'
const formLines =
  "<script>caches.keys().then((names) => { for (const name of names) if (name.startsWith('mattcut-static-')) caches.delete(name) })</script>"
// The form loads nothing, least of all from another address.
const form = (lines, head) => `<!doctype html><html lang="en"><head><title>Password</title>${head}</head><body>
<form method="post" action="/mattcut/api/login"><label>Password <input type="password" name="password" autofocus></label>
<button>Sign in</button></form>${lines ? formLines : ''}</body></html>`

// The page and the worker keep lists of their own requests. The page writes
// them to the console, so that they can still be read while a reload hangs.
const pageList = `<script>(() => {
  const say = (what, url) => console.log('request-list ' + JSON.stringify({ at: Date.now(), page: performance.timeOrigin, what, url: String(url) }))
  say('page', location.href)
  const ask = window.fetch
  let count = 0
  window.fetch = async (...args) => {
    const name = ++count + ' ' + (args[0].url || args[0])
    say('began', name)
    try { return await ask(...args) } finally { say('ended', name) }
  }
  new PerformanceObserver((list) => list.getEntries().forEach((entry) => say('loaded', entry.name))).observe({ type: 'resource', buffered: true })
  addEventListener('load', () => say('load event', location.href))
  addEventListener('pagehide', () => say('left', location.href))
})()</script>`
const workerList = `self.testRequests = []
{
  const ask = self.fetch.bind(self)
  self.fetch = async (request, init) => {
    const entry = { url: String(request.url || request), began: Date.now() }
    self.testRequests.push(entry)
    try {
      // A navigation is sent on as it is.
      const reply = await (request.url ? ask(request, init) : ask(request, { ...init, headers: { 'X-Test-Worker': '1' } }))
      entry.status = reply.status
      return reply
    } catch (error) {
      entry.error = String(error)
      throw error
    } finally {
      entry.ended = Date.now()
    }
  }
  // Lets the server hold an installation whose copy is complete, right before the activation.
  const skip = self.skipWaiting.bind(self)
  self.skipWaiting = async () => { await ask('/mattcut/test/before-activation'); return skip() }
}
`

async function startSite() {
  const site = {
    sessions: new Set(), password, lines: false, refuseSignOut: false, down: false,
    /** Answers to the worker take this long, so that an installation lasts as on a real line. */
    delay: 0,
    /** Requests for which this returns true wait until release(). */
    hold: () => false,
    held: [], log: [],
  }
  site.release = () => {
    site.hold = () => false
    for (const go of site.held.splice(0)) go()
  }
  site.open = () => site.log.filter((entry) => !entry.ended)
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname.replace(/^\/mattcut\//, '')
    const worker = !!req.headers['x-test-worker']
    const entry = { method: req.method, path, worker, mode: req.headers['sec-fetch-mode'], began: Date.now() }
    site.log.push(entry)
    res.on('close', () => { entry.ended = Date.now(); entry.status = res.statusCode; entry.complete = res.writableFinished })
    if (site.down) return req.socket.destroy()
    // The editor page itself is asked for by an opening, or by the installation, which says so.
    const asked = { path, worker, navigation: !path && !worker }
    if (site.hold(asked)) await new Promise((ok) => site.held.push(ok))
    else if (worker && site.delay) await sleep(site.delay)
    if (res.destroyed) return
    const send = (status, headers, body) => {
      res.writeHead(status, { 'cache-control': 'no-store', ...headers })
      res.end(body)
    }
    const session = /mattcut-test=(\w+)/.exec(req.headers.cookie || '')?.[1]
    if (path === 'api/login' && req.method === 'POST') {
      let body = ''
      for await (const part of req) body += part
      if (new URLSearchParams(body).get('password') !== site.password) return send(401, { 'content-type': 'text/html' }, form(site.lines, pageList))
      const id = 's' + site.log.length + Math.random().toString(36).slice(2)
      site.sessions.add(id)
      return send(303, { location: '/mattcut/', 'set-cookie': `mattcut-test=${id}; Path=/mattcut/; HttpOnly; Max-Age=604800` })
    }
    if (path === 'api/logout' && req.method === 'POST') {
      if (site.refuseSignOut) return send(500, {})
      site.sessions.delete(session)
      return send(204, { 'set-cookie': 'mattcut-test=; Path=/mattcut/; Max-Age=0' })
    }
    if (path === 'test/before-activation') return send(204, {})
    if (path === 'offline.js') {
      const release = { ...manifest, privateSite: true, html: manifest.html.replace('<head>', '<head>' + privateMark + pageList) }
      return send(200, { 'content-type': types['.js'] }, ['const manifest=' + JSON.stringify(release), workerList + workerCode.join('\n')].join('\n'))
    }
    if (!site.sessions.has(session)) return send(401, { 'content-type': 'text/html' }, form(site.lines, pageList))
    if (path === '')
      return send(200, { 'content-type': 'text/html', 'x-mattcut-session-until': String(Date.now() + 7 * day) },
        html.replace('<head>', '<head>' + privateMark + pageList))
    try {
      if (!/^[\w./-]+$/.test(path) || path.includes('..')) throw Error('outside the build')
      const bytes = readFileSync(join(dist, path))
      return send(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }, bytes)
    } catch {
      return send(404, {})
    }
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  site.url = `http://127.0.0.1:${server.address().port}/mattcut/`
  site.changePassword = () => { site.password += '!'; site.sessions.clear() }
  site.close = () => { server.closeAllConnections(); return new Promise((ok) => server.close(ok)) }
  return site
}

const passwordField = (page) => page.getByLabel('Password')
const editor = (page) => page.locator('.filmstrip').first()
async function signIn(site, page) {
  if (!page.url().startsWith(site.url)) await page.goto(site.url)
  await passwordField(page).fill(site.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await editor(page).waitFor({ timeout: 20_000 })
}
async function clickSignOut(page) {
  await page.getByTitle('Keyboard shortcuts and help').click()
  await page.getByRole('button', { name: 'Log out', exact: true }).click()
}
const until = async (what, check, ms = 30_000) => {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    if (await check()) return
    if (Date.now() > end) throw Error('Waited too long: ' + what)
  }
}
/** Waits until no request is open and no worker is being installed, for 1.5 s in a row. */
async function quiet(site, page) {
  let since = Date.now()
  await until('the browser comes to rest', async () => {
    const installing = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/mattcut/')
      return !!(registration?.installing || registration?.waiting || registration?.active?.state === 'activating')
    }).catch(() => true)
    if (installing || site.open().length || site.held.length) since = Date.now()
    return Date.now() - since > 1500
  }, 60_000)
}
const programFiles = (page) => page.evaluate(async () => {
  const files = []
  for (const name of await caches.keys())
    if (name.startsWith('mattcut-static-'))
      for (const request of await (await caches.open(name)).keys()) files.push(name + ' ' + new URL(request.url).pathname)
  return files
})
/** Opens MattCut while the site is down. Afterwards the site is up again. */
async function opensOffline(site, page) {
  site.down = true
  try {
    await page.goto(site.url, { timeout: 15_000 }).catch(() => {})
    return await editor(page).waitFor({ timeout: 8_000 }).then(() => true, () => false)
  } finally {
    site.down = false
  }
}

/** A project, a setting and made-up entries in both model caches. */
const plant = (page) => page.evaluate(async () => {
  const base = await new Promise((ok, bad) => {
    const request = indexedDB.open('mattcut-studio', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' }).createIndex('recent', 'updated')
    request.onsuccess = () => ok(request.result)
    request.onerror = () => bad(request.error)
  })
  await new Promise((ok, bad) => {
    const change = base.transaction('projects', 'readwrite')
    change.objectStore('projects').put({ id: 'made-up', name: 'Made-up project', updated: 1, bytes: new Uint8Array([1, 2, 3]) })
    change.oncomplete = ok
    change.onabort = () => bad(change.error)
  })
  base.close()
  localStorage.setItem('mattcut-made-up-setting', 'kept')
  await (await caches.open('mattcut-speech-3.8.1-tiny-v1')).put('/mattcut/speech/tiny-v1/made-up.bin', new Response('speech'))
  await (await caches.open('mattcut-local-models-campplus1-silero5-opus1')).put('/mattcut/speakers/made-up.bin', new Response('voices'))
})
const planted = (page) => page.evaluate(async () => {
  const base = await new Promise((ok, bad) => {
    const request = indexedDB.open('mattcut-studio', 1)
    request.onsuccess = () => ok(request.result)
    request.onerror = () => bad(request.error)
  })
  const project = await new Promise((ok, bad) => {
    const request = base.transaction('projects').objectStore('projects').get('made-up')
    request.onsuccess = () => ok(request.result)
    request.onerror = () => bad(request.error)
  })
  base.close()
  const model = async (cacheName, url) => (await caches.match(url, { cacheName }))?.text()
  return JSON.stringify([
    project && { ...project, bytes: [...project.bytes] },
    localStorage.getItem('mattcut-made-up-setting'),
    await model('mattcut-speech-3.8.1-tiny-v1', '/mattcut/speech/tiny-v1/made-up.bin'),
    await model('mattcut-local-models-campplus1-silero5-opus1', '/mattcut/speakers/made-up.bin'),
  ])
})
const ownThings = JSON.stringify([
  { id: 'made-up', name: 'Made-up project', updated: 1, bytes: [1, 2, 3] }, 'kept', 'speech', 'voices',
])

const tests = []
/** Every test has a site and a browser context of its own. */
const test = (name, act) => tests.push({ name, act })

test('20 sign-outs 0.1 to 0.5 s after the editor is ready leave no program file', async ({ site, browser }) => {
  // The form has no lines here, so MattCut alone has to remove the files.
  site.delay = 40
  const left = []
  for (let round = 0; round < 20; round++) {
    const context = await browser.newContext()
    const page = await context.newPage()
    await signIn(site, page)
    await sleep(100 + round * 20)
    await clickSignOut(page)
    await passwordField(page).waitFor({ timeout: 15_000 })
    await quiet(site, page)
    const files = await programFiles(page)
    if (files.length) left.push(`round ${round}: ${files.length}`)
    await context.close()
  }
  assert.deepEqual(left, [])
})

const count = manifest.files.length - 1
const moments = [
  ['the first file', 1], ['a middle file', Math.floor(count / 2)], ['all files but the last', count - 1], ['the last file, right before the activation', Infinity],
]
for (const [moment, allowed] of moments)
  for (const secondTab of [false, true])
    test(`signing out${secondTab ? ' in a second tab' : ''}, with the installation held after ${moment}`, async ({ site, context }) => {
      let rest = allowed
      site.hold = ({ path, worker }) => path === 'test/before-activation' || (worker && !!path && path !== 'index.html' && rest-- <= 0)
      const page = await context.newPage()
      await signIn(site, page)
      await plant(page)
      // How many downloads run at once is up to the browser. Chromium sends fewer than four for an installing worker.
      await until('the installation is held', async () => site.held.length > 0 && (await programFiles(page)).length >= Math.min(allowed, count))
      let tab = page
      if (secondTab) {
        tab = await context.newPage()
        await tab.goto(site.url)
        await editor(tab).waitFor()
      }
      await clickSignOut(tab)
      await passwordField(tab).waitFor({ timeout: 15_000 })
      site.release()
      await quiet(site, tab)
      assert.deepEqual(await programFiles(tab), [])
      assert.equal(await planted(tab), ownThings)
      assert.equal(await opensOffline(site, tab), false)
    })

test('a browser closed in the middle of an installation does not open signed out, and the form removes the rest', async ({ site }) => {
  site.lines = true
  const profile = mkdtempSync(join(tmpdir(), 'mattcut-signout-'))
  try {
    let allowed = Math.floor(count / 2)
    site.hold = ({ path, worker }) => worker && !!path && path !== 'index.html' && allowed-- <= 0
    let context = await chromium.launchPersistentContext(profile, launchOptions)
    let page = await context.newPage()
    await signIn(site, page)
    await until('the installation is held', () => site.held.length > 0)
    await sleep(500)
    assert.ok((await programFiles(page)).length > 0)
    await context.close()
    site.release()
    site.sessions.clear()
    context = await chromium.launchPersistentContext(profile, launchOptions)
    try {
      page = await context.newPage()
      assert.equal(await opensOffline(site, page), false)
      await page.goto(site.url)
      await passwordField(page).waitFor()
      await quiet(site, page)
      assert.deepEqual(await programFiles(page), [])
    } finally {
      await context.close()
    }
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

/** A signed-in page whose copy is complete. */
async function finished(site, context) {
  const page = await context.newPage()
  await signIn(site, page)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await quiet(site, page)
  assert.equal((await programFiles(page)).length, manifest.files.length)
  await plant(page)
  return page
}

test('a second open tab brings no program file back within 20 s', async ({ site, context }) => {
  const page = await finished(site, context)
  const second = await context.newPage()
  await second.goto(site.url)
  await editor(second).waitFor()
  await clickSignOut(page)
  await passwordField(page).waitFor({ timeout: 15_000 })
  await sleep(20_000)
  assert.deepEqual(await programFiles(page), [])
  assert.equal(await passwordField(second).count(), 1)
  assert.equal(await planted(page), ownThings)
})

test('a changed password closes and removes the copy at the next opening', async ({ site, context }) => {
  const page = await finished(site, context)
  site.changePassword()
  await page.reload()
  await passwordField(page).waitFor()
  await quiet(site, page)
  assert.deepEqual(await programFiles(page), [])
  assert.equal(await planted(page), ownThings)
  assert.equal(await opensOffline(site, page), false)
})

test('the copy opens when the server accepts and never answers, and a late refusal still closes it', async ({ site, context }) => {
  const page = await finished(site, context)
  site.hold = ({ navigation }) => navigation
  const began = Date.now()
  await page.goto(site.url, { waitUntil: 'commit', timeout: 15_000 })
  await editor(page).waitFor({ timeout: 10_000 })
  assert.ok(Date.now() - began >= 3_900, 'the copy did not wait for the server')
  site.changePassword()
  site.release()
  await quiet(site, page)
  assert.deepEqual(await programFiles(page), [])
  assert.equal(await planted(page), ownThings)
})

test('without a copy the page goes on waiting for the server', async ({ site, context }) => {
  const page = await finished(site, context)
  await page.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith('mattcut-static-')) await caches.delete(name)
  })
  site.hold = ({ navigation }) => navigation
  let shown = false
  const opening = page.goto(site.url, { waitUntil: 'commit', timeout: 60_000 }).then(() => { shown = true })
  await sleep(15_000)
  assert.equal(shown, false)
  site.release()
  await opening
  await editor(page).waitFor()
})

test('a copy deleted under an active worker comes back after one opening', async ({ site, context }) => {
  const page = await finished(site, context)
  await page.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith('mattcut-static-')) await caches.delete(name)
  })
  await page.reload()
  await editor(page).waitFor()
  await quiet(site, page)
  assert.equal((await programFiles(page)).length, manifest.files.length)
  assert.equal(await planted(page), ownThings)
  assert.equal(await opensOffline(site, page), true)
})

const withLimit = (work, ms = 3000) => Promise.race([
  Promise.resolve(work).catch((error) => String(error)), sleep(ms).then(() => 'no answer within ' + ms + ' ms'),
])
const workerState = (context) => Promise.all(context.serviceWorkers().map((worker) => withLimit(worker.evaluate(async () => ({
  active: self.registration.active?.state, waiting: self.registration.waiting?.state, installing: self.registration.installing?.state,
  caches: await caches.keys(), locks: await navigator.locks.query(), requests: self.testRequests,
})))))

test('60 rounds of sign-out and reload show a usable password form within 5 s', async ({ site, browser }) => {
  // A failure here is a finding. More than 10 s end the run and keep what was seen.
  site.delay = 40
  const failures = []
  const loads = []
  let context, page, list
  try {
    for (let round = 0; round < 60; round++) {
      // Every tenth round begins with a first installation, the others with an active worker.
      if (round % 10 === 0) {
        await context?.close()
        context = await browser.newContext()
        page = await context.newPage()
        page.on('console', (message) => { if (message.text().startsWith('request-list ')) list.push(message.text().slice(13)) })
        page.on('load', () => { loads.at(-1).load ??= Date.now() - loads.at(-1).began })
      }
      list = []
      loads.push({ round, step: 'sign in', began: Date.now() })
      await signIn(site, page)
      await sleep(100 + (round % 20) * 20)
      for (const step of ['sign out', 'reload']) {
        const logged = site.log.length
        const from = { round, step, began: Date.now() }
        loads.push(from)
        const usable = (async () => {
          if (step === 'sign out') await clickSignOut(page)
          else await page.reload({ waitUntil: 'commit', timeout: 0 })
          await passwordField(page).waitFor({ timeout: 0 })
          await passwordField(page).fill('typed')
          assert.equal(await passwordField(page).inputValue(), 'typed')
        })()
        usable.catch(() => {})
        const finding = async (reason) => {
          const found = {
            round, step, reason, after: Date.now() - from.began, openRequests: site.open(), server: site.log.slice(logged),
            page: list.slice(), worker: await workerState(context),
          }
          failures.push(found)
          return found
        }
        const done = usable.then(() => 'usable', (error) => 'failed: ' + error.message)
        let result = await Promise.race([done, sleep(5000)])
        if (!result) {
          const found = await finding('the form was not usable within 5 s')
          result = await Promise.race([done, sleep(Math.max(0, 10_000 - (Date.now() - from.began)))])
          found.end = result ? result + ' after ' + (Date.now() - from.began) + ' ms' : 'a hang of more than 10 s'
          if (!result) {
            found.workerAtTheEnd = await workerState(context)
            throw Error('A hang of more than 10 s in round ' + round + ', ' + step)
          }
        } else if (result !== 'usable') await finding(result)
        from.usable = Date.now() - from.began
      }
    }
    assert.equal(failures.length, 0, failures.length + ' of 120 openings of the form failed')
  } finally {
    const file = join(tmpdir(), `mattcut-signout-rounds-${process.pid}.json`)
    writeFileSync(file, JSON.stringify({ failures, loads }, null, 1))
    const slowest = (key) => Math.max(0, ...loads.filter((entry) => entry.step !== 'sign in').map((entry) => entry[key] ?? 0))
    const without = loads.filter((entry) => entry.step !== 'sign in' && entry.load === undefined).length
    console.log(`  slowest usable form ${slowest('usable')} ms, slowest load event ${slowest('load')} ms, ${without} without one. Lists: ${file}`)
    await withLimit(context?.close(), 10_000)
  }
})

async function run() {
  const browser = await chromium.launch(launchOptions)
  let failed = 0
  let ran = 0
  try {
    for (const { name, act } of tests.filter((one) => one.name.includes(only))) {
      const site = await startSite()
      const context = await browser.newContext()
      const began = Date.now()
      ran++
      try {
        await act({ site, browser, context })
        console.log(`passed  ${name} (${Date.now() - began} ms)`)
      } catch (error) {
        failed++
        console.log(`FAILED  ${name} (${Date.now() - began} ms)\n${error.stack}`)
      } finally {
        site.release()
        await withLimit(context.close(), 10_000)
        await site.close()
      }
    }
  } finally {
    await browser.close()
  }
  console.log(`${ran - failed} of ${ran} passed`)
  if (failed || !ran) process.exitCode = 1
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
