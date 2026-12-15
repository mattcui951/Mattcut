const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright')

const desktop = path.join(__dirname, '..')
const executable = process.env.MATTCUT_TEST_EXE
const assets = executable
  ? path.join(path.dirname(executable), process.platform === 'darwin' ? '../Resources/web-dist' : 'resources/web-dist')
  : path.join(desktop, '../web/dist')

async function open(profile) {
  const options = {
    executablePath: executable || require('electron'),
    args: [
      ...(executable ? [] : [desktop]),
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    env: { ...process.env },
    timeout: 30000,
  }
  delete options.env.ELECTRON_RUN_AS_NODE
  const electron = await _electron.launch(options)
  const page = await electron.firstWindow()
  page.setDefaultTimeout(20000)
  return { electron, page }
}

test('bundled editor transcribes offline, exports and restores drafts', { timeout: 240000 }, async (t) => {
  // On macOS Electron resolves /var to /private/var before reporting userData.
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mattcut-electron-')))
  let editor
  t.after(async () => {
    await editor?.electron.close()
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  editor = await open(profile)
  const { electron, page } = editor
  const diagnostic = []
  page.on('pageerror', (error) => diagnostic.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostic.push(message.text())
  })
  t.after(() => { if (diagnostic.length) t.diagnostic(diagnostic.join('\n')) })

  await page.getByTitle('Projects and file options').waitFor()
  assert.match(page.url(), /^mattcut:\/\/app\/mattcut\//)
  assert.deepEqual(await page.evaluate(() => [
    window.isSecureContext, typeof globalThis.require, typeof globalThis.process,
  ]), [true, 'undefined', 'undefined'])
  const settings = await electron.evaluate(({ BrowserWindow, app }) => {
    const web = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return [web.sandbox, web.contextIsolation, web.nodeIntegration, app.isPackaged, app.getPath('userData')]
  })
  assert.deepEqual(settings, [true, true, false, Boolean(executable), profile])
  assert.equal(await electron.evaluate(({ Menu }) =>
    Menu.getApplicationMenu().items.some(({ submenu }) =>
      submenu?.items.some(({ label }) => label === 'Check for Updates…'))), true)
  await electron.evaluate(({ session }) => session.defaultSession.enableNetworkEmulation({ offline: true }))

  assert.deepEqual(await page.evaluate(async () => {
    const video = await fetch('/mattcut/demo/1.mp4', { headers: { Range: 'bytes=0-15' } })
    const wasm = await fetch('/mattcut/speech/runtime/ort-wasm-simd-threaded.jsep.wasm', { method: 'HEAD' })
    let remoteBlocked = false
    try { await fetch('https://example.invalid/') } catch { remoteBlocked = true }
    return [video.status, (await video.arrayBuffer()).byteLength, wasm.headers.get('content-type'), remoteBlocked]
  }), [206, 16, 'application/wasm', true])
  assert.equal(await page.evaluate(() => window.open('https://example.invalid/') === null), true)

  // Boot the actual local Whisper module and run a short WASM inference using
  // samples from the bundled demo audio. The audio does not need to contain speech.
  const speech = await page.evaluate(async (model) => {
    const audio = new AudioContext({ sampleRate: 16000 })
    const decoded = await audio.decodeAudioData(await (await fetch('/mattcut/demo/beat.wav')).arrayBuffer())
    const samples = decoded.getChannelData(0).slice(0, 24000)
    await audio.close()
    const worker = new Worker('/mattcut/speech/recognize.js', { type: 'module' })
    try {
      return await new Promise((resolve, reject) => {
        worker.onerror = (event) => reject(Error(event.message || 'Speech worker failed to load'))
        worker.onmessage = ({ data }) => {
          if (data.type !== 'progress') resolve(data)
        }
        worker.postMessage({
          samples,
          windows: [{ from: 0, to: samples.length, start: 0, end: samples.length / 16000 }],
          language: 'en',
          model,
        }, [samples.buffer])
      })
    } finally {
      worker.terminate()
    }
  }, 'base')
  assert.equal(speech.type, 'done', speech.message)
  assert.equal(speech.results.length, 1)
  t.diagnostic('Bundled Whisper Base WASM ran with Chromium offline')

  const creditsWindow = electron.waitForEvent('window')
  await page.getByTitle('Keyboard shortcuts and help').click()
  await page.getByRole('link', { name: 'Sample credits' }).click()
  const credits = await creditsWindow
  await credits.waitForLoadState()
  assert.equal(credits.url(), 'mattcut://app/mattcut/demo/credits.txt')
  assert.ok((await credits.locator('body').innerText()).trim().length > 20)
  await credits.close()
  await page.getByRole('dialog', { name: 'Editor help' }).getByTitle('Close').click()

  const title = page.getByTitle('Projects and file options')
  await title.click()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Import footage and music', { exact: true }).setInputFiles(path.join(assets, 'demo/1.jpg'))
  await page.getByText('Media imported', { exact: true }).waitFor()
  assert.equal(await page.locator('meta[name="mattcut-access"]').count(), 0)
  await page.locator('.visual-section summary').filter({ hasText: 'Color' }).click()
  await page.getByRole('searchbox', { name: 'Search filters' }).fill('silver')
  await page.getByRole('button', { name: 'Soft Silver', exact: true }).click()
  await page.getByRole('slider', { name: 'Filter intensity' }).press('Home')
  await page.getByRole('slider', { name: 'Filter intensity' }).press('End')
  await page.getByRole('button', { name: 'Text', exact: true }).click()
  await page.locator('.caption-templates summary').click()
  await page.getByRole('button', { name: 'Gold', exact: true }).click()
  await page.getByRole('button', { name: 'Caption', exact: true }).click()
  await page.locator('.title-style summary').filter({ hasText: 'Appearance' }).click()
  await page.getByLabel('Letter spacing (%)', { exact: true }).first().waitFor()
  t.diagnostic('Applied a clip filter and a caption template offline')
  await title.click()
  await page.getByRole('textbox', { name: 'Project name' }).fill('Offline Smoke Draft')
  await page.getByRole('dialog', { name: 'Projects' }).getByTitle('Close').click()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByRole('button', { name: 'Export video', exact: true }).click()
  const exportLink = page.getByRole('link', { name: /^Download / })
  await exportLink.waitFor({ timeout: 60000 })
  const savedPath = path.join(profile, 'smoke-video')
  await electron.evaluate(({ session }, destination) => {
    session.defaultSession.once('will-download', (_event, item) => {
      item.setSavePath(destination)
    })
  }, savedPath)
  await exportLink.click()
  let exported
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      exported = await fs.readFile(savedPath)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await delay(100)
    }
  }
  assert.ok(exported?.length > 4096, 'Expected a non-empty downloaded video')
  assert.ok(
    exported.toString('ascii', 4, 8) === 'ftyp' || exported.readUInt32BE(0) === 0x1a45dfa3,
    'Expected an MP4, MOV or WebM container signature',
  )
  t.diagnostic(`Downloaded a ${exported.length}-byte video`)
  await electron.close()
  editor = await open(profile)
  await editor.page.getByTitle('Projects and file options').filter({ hasText: 'Offline Smoke Draft' }).waitFor()
  t.diagnostic('Renamed draft survived an app restart')
  const remoteNavigation = await editor.electron.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents
    const attempted = new Promise((resolve) => {
      contents.once('will-frame-navigate', (event) => resolve([event.url, event.defaultPrevented]))
    })
    await contents.executeJavaScript("window.location.assign('https://example.invalid/')")
    return attempted
  })
  assert.deepEqual(remoteNavigation, ['https://example.invalid/', true])
  assert.match(editor.page.url(), /^mattcut:\/\/app\/mattcut\//)
})
