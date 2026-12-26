const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const {
  appURL, permissions, allowsCheck, allowsRequest, createAssetHandler, canRequest, isAppPage, matchesAppOrigin,
} = require('../protocol.cjs')

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mattcut-protocol-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  await Promise.all([
    fs.writeFile(path.join(folder, 'index.html'), '<title>Fixture</title>'),
    fs.writeFile(path.join(folder, 'media.mp4'), '0123456789'),
    fs.writeFile(path.join(folder, 'runtime.wasm'), 'wasm'),
  ])
  return createAssetHandler(folder)
}

test('serves streaming ranges, MIME, HEAD and unsatisfiable requests', async (t) => {
  const handle = await fixture(t)
  for (const [range, contentRange, body] of [
    ['bytes=2-4', 'bytes 2-4/10', '234'],
    ['bytes=7-', 'bytes 7-9/10', '789'],
    ['bytes=-2', 'bytes 8-9/10', '89'],
    ['bytes=7-99999', 'bytes 7-9/10', '789'],
  ]) {
    const response = await handle(new Request(appURL + 'media.mp4', { headers: { Range: range } }))
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-type'), 'video/mp4')
    assert.equal(response.headers.get('content-range'), contentRange)
    assert.equal(response.headers.get('content-length'), String(body.length))
    assert.equal(await response.text(), body)
  }
  const unsatisfiable = await handle(new Request(appURL + 'media.mp4', { headers: { Range: 'bytes=10-' } }))
  assert.equal(unsatisfiable.status, 416)
  assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */10')
  const head = await handle(new Request(appURL + 'runtime.wasm', { method: 'HEAD' }))
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-type'), 'application/wasm')
  assert.equal(head.headers.get('content-length'), '4')
  assert.equal(await head.text(), '')
})

test('rejects unrelated hosts, traversals and platform-special paths', async (t) => {
  const handle = await fixture(t)
  for (const url of [
    'mattcut://other/mattcut/index.html',
    'mattcut://app:1337/mattcut/index.html',
    appURL + '../index.html',
    appURL + '%2e%2e%5cindex.html',
    appURL + '%2e%2e%2findex.html',
    appURL + 'index.html%3a%3a%24DATA',
    appURL + 'index.html%20',
    appURL + 'nul',
    appURL + '%00',
    appURL + '%E0',
  ]) {
    assert.equal((await handle(new Request(url))).status, 404, url)
  }
  assert.equal((await handle(new Request(appURL, { method: 'POST' }))).status, 405)
  assert.equal(await (await handle(new Request(appURL + '?check=1'))).text(), '<title>Fixture</title>')
  assert.equal(isAppPage(appURL + '?check=1'), true)
  assert.equal(isAppPage(appURL + 'media.mp4'), false)
  assert.equal(matchesAppOrigin('mattcut://untrusted@app/mattcut/index.html'), false)
  assert.equal(canRequest('https://github.com/mattcui951/Mattcut'), false)
  assert.equal(canRequest('file:///example.mp4'), false)
})

test('only the page of the window has permissions, and a chosen file or folder may be checked without a page', () => {
  const page = {}, origins = [['mattcut://app/', true], ['mattcut://other/', false], ['https://example.invalid/', false], ['', false]]
  assert.deepEqual([...permissions], [
    'clipboard-sanitized-write', 'display-capture', 'fileSystem', 'fullscreen', 'media', 'persistent-storage',
  ])
  for (const permission of [...permissions, 'notifications', 'geolocation', 'filesystem', 'unknown'])
    for (const [origin, own] of origins)
      for (const isMainFrame of [true, false])
        for (const [name, contents] of [['window', page], ['another page', {}], ['no page', null], ['no page', undefined]]) {
          const asked = [permission, origin, isMainFrame, name].join(' ')
          const window = contents === page && isMainFrame && own && permissions.has(permission)
          assert.equal(allowsRequest(page, contents, permission, origin, isMainFrame), window, 'request ' + asked)
          assert.equal(allowsCheck(page, contents, permission, origin, isMainFrame),
            window || (!contents && permission === 'fileSystem' && own), 'check ' + asked)
          assert.equal(allowsRequest(undefined, contents, permission, origin, isMainFrame, page),
            contents === page && isMainFrame && own && permission === 'fileSystem', 'page for commands ' + asked)
          // Before the window is open and after it was closed.
          assert.equal(allowsRequest(undefined, contents, permission, origin, isMainFrame), false, 'closed ' + asked)
        }
})
