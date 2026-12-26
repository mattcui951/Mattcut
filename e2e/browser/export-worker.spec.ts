import { get } from 'node:http'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { root } from '../paths'
import { test, expect, frameBytes, framePixel, patchWorker, probe, Studio } from '../studio'

const panel = (s: Studio) => s.dialog('Export video')
const link = (s: Studio) => panel(s).getByRole('link', { name: /^Download / })
async function begin(s: Studio) {
  await s.click('Export')
  await s.click('Export video')
}
async function finish(s: Studio) {
  await expect(link(s)).toBeVisible({ timeout: 50_000 })
  return s.download(() => link(s).click())
}

test('exporting a 10 second 1080p clip keeps the page responsive while playing and editing', async ({ studio: s, page }) => {
  await s.start('long.mp4')
  await s.click('Projects')
  await page.getByLabel('Canvas resolution').selectOption('1080')
  await page.getByTitle('Close').click()
  await s.saved()
  await s.click('Export')
  await page.evaluate(() => {
    const tasks: number[] = []
    new PerformanceObserver((list) => tasks.push(...list.getEntries().map((entry) => entry.duration))).observe({ entryTypes: ['longtask'] })
    Object.assign(window, { tasks })
  })
  await s.click('Export video')
  await expect.poll(() => panel(s).getByRole('progressbar').evaluate((bar: HTMLProgressElement) => bar.value), { timeout: 30_000 }).toBeGreaterThan(0)
  expect(page.workers().some((worker) => worker.url().includes('export-worker'))).toBe(true)
  // The dialog covers the editor, so the controls behind it are used from the page itself.
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('.play')!.click())
  await expect.poll(() => s.time()).toBeGreaterThan(0.3)
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[title="Lock shot"]')!.click())
  await s.expectDraft((d) => d.segments[0].locked, true)
  const file = await finish(s)
  const tasks = await page.evaluate(() => (window as unknown as { tasks: number[] }).tasks)
  console.log('longest main-thread task: ' + Math.round(Math.max(0, ...tasks)) + ' ms')
  expect(Math.max(0, ...tasks)).toBeLessThanOrEqual(200)
  const info = probe(file.path)
  expect(info).toMatchObject({ width: 1920, height: 1080, audio: 'aac' })
  expect(Math.abs(info.duration - 10)).toBeLessThan(0.1)
  expect(page.workers().some((worker) => worker.url().includes('export-worker')), 'the worker is gone').toBe(false)
})

test('an export completes in a hidden Electron window', async ({ baseURL }) => {
  // Playwright keeps every page it controls visible, so it disconnects before the window hides. The page then reports through its title.
  const profile = mkdtempSync(join(tmpdir(), 'mattcut-hidden-'))
  // The headless shell cannot hide a tab, and full Chromium tries to sign in to the Windows account (see playwright.config.ts).
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const browser = spawn(createRequire(join(root, 'desktop/package.json'))('electron') as string, [
    join(root, 'e2e/hidden-window.cjs'), '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  ], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const gone = new Promise((done) => browser.once('exit', done))
  try {
    const portFile = join(profile, 'DevToolsActivePort')
    await expect.poll(() => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'), { timeout: 20_000 }).toBe(true)
    const address = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0]
    let connection = await chromium.connectOverCDP(address)
    const page = connection.contexts()[0].pages()[0]
    const s = new Studio(page)
    Object.assign(s, { url: baseURL })
    await s.start('long.mp4')
    await page.evaluate(() => {
      const seen: string[] = []
      const note = () => {
        const step = document.querySelector('.export-actions a[download]') ? 'done'
          : document.querySelector('[aria-label="Video export progress"]') ? 'running' : 'idle'
        const now = step + ' ' + document.visibilityState
        if (now === seen.at(-1)) return
        seen.push(now)
        document.title = seen.join(', ')
      }
      document.addEventListener('visibilitychange', note)
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true })
    })
    await begin(s)
    await connection.close()
    // The system picks the port, and fetch refuses some of them.
    const ask = (path: string) => new Promise<string>((ok, bad) => {
      get(address + path, (answer) => { let text = ''; answer.on('data', (part) => (text += part)).on('end', () => ok(text)) }).on('error', bad)
    })
    const tabs = async () => JSON.parse(await ask('/json/list')) as { id: string; type: string; url: string; title: string }[]
    browser.send('hide')
    // This list comes from the browser and does not touch the page. A page that became visible again would add that to its title.
    const title = async () => (await tabs()).find((tab) => tab.url.startsWith(baseURL!))?.title
    await expect.poll(title, { timeout: 5000 }).toBe('idle visible, running visible, running hidden')
    await expect.poll(title, { timeout: 45_000 }).toBe('idle visible, running visible, running hidden, done hidden')
    connection = await chromium.connectOverCDP(address)
    const back = connection.contexts()[0].pages().find((open) => open.url().startsWith(baseURL!))!
    const duration = await back.evaluate(async () => {
      const video = document.createElement('video')
      video.src = document.querySelector<HTMLAnchorElement>('.export-actions a[download]')!.href
      await new Promise((ready, fail) => { video.onloadedmetadata = ready; video.onerror = fail })
      return video.duration
    })
    expect(Math.abs(duration - 10)).toBeLessThan(0.1)
    // Ends every process of the browser, so that the profile can be deleted.
    await (await connection.newBrowserCDPSession()).send('Browser.close').catch(() => undefined)
    await Promise.race([gone, new Promise((later) => setTimeout(later, 5000))])
  } finally {
    browser.kill()
    await gone
    await expect(() => rmSync(profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  }
})

test('cancel stops within a second, and an export started right after it is complete', async ({ studio: s, page }) => {
  await s.start('long.mp4')
  await begin(s)
  await expect.poll(() => panel(s).getByRole('progressbar').evaluate((bar: HTMLProgressElement) => bar.value), { timeout: 30_000 }).toBeGreaterThan(0)
  const start = Date.now()
  await s.click('Cancel')
  await expect(panel(s).getByText('Export canceled.')).toBeVisible({ timeout: 1000 })
  expect(Date.now() - start).toBeLessThan(1000)
  await s.click('Export video')
  const info = probe((await finish(s)).path)
  expect(Math.abs(info.duration - 10)).toBeLessThan(0.1)
  expect(page.workers().filter((worker) => worker.url().includes('export-worker'))).toHaveLength(0)
})

test('an image that only the page can read is exported on the main thread', async ({ studio: s, page }) => {
  await s.start('drawing.svg')
  await page.getByLabel('Length (s)').fill('1')
  await page.getByLabel('Length (s)').press('Enter')
  await s.saved()
  const [r, g, b] = framePixel((await s.exportVideo()).path, 0.5, 0.5, 0.5)
  expect([Math.abs(r - 0x20), Math.abs(g - 0xc0), Math.abs(b - 0x40)].every((difference) => difference < 12)).toBe(true)
})

for (const [what, code] of [
  ['a video the worker cannot decode', 'self.VideoDecoder = undefined'],
  ['a worker without WebGL 2', 'const get = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...rest) { return type === "webgl2" ? null : get.call(this, type, ...rest) }'],
  ['a worker that does not start', 'throw Error("no worker")'],
])
  test(`${what} is exported on the main thread`, async ({ studio: s, page }) => {
    await patchWorker(page, code)
    // Decoding frame by frame through a video element is slow.
    if (code.includes('VideoDecoder')) await page.addInitScript(() => { Object.assign(window, { VideoDecoder: undefined }) })
    await s.start('clip.mp4')
    const file = await s.exportVideo()
    expect(Math.abs(probe(file.path).duration - 3)).toBeLessThan(0.1)
    const [r, g, b] = framePixel(file.path, 1, 0.25, 0.25)
    expect(r > 200 && g < 60 && b < 60).toBe(true)
  })

test('[STATE-12] a lost graphics context ends the export with an explanation', async ({ studio: s, page }) => {
  await patchWorker(page, 'const get = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...rest) { const gl = get.call(this, type, ...rest); if (type === "webgl2" && !self.found) { self.found = true; setTimeout(() => gl.getExtension("WEBGL_lose_context").loseContext(), 400) } return gl }')
  await s.start('long.mp4')
  await begin(s)
  await expect(panel(s).getByRole('alert')).toHaveText('The graphics card was reset during export. Try again.', { timeout: 20_000 })
  await expect(s.button('Export video', panel(s))).toBeEnabled()
})

test('the exported frame at one second matches the preview', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.section('Color')
  await page.getByRole('button', { name: 'Warm', exact: true }).click()
  await s.toFrame(30)
  await s.tool('Text')
  await s.click('Title')
  await s.saved()
  await s.picture()
  const preview = Buffer.from(await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!
    copy.drawImage(canvas, 0, 0)
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
    let text = ''
    for (let i = 0; i < data.length; i += 4) text += String.fromCharCode(data[i], data[i + 1], data[i + 2])
    return btoa(text)
  }), 'base64')
  const exported = frameBytes((await s.exportVideo()).path, 1)
  expect(exported.length).toBe(preview.length)
  let sum = 0
  for (let i = 0; i < preview.length; i++) sum += Math.abs(preview[i] - exported[i])
  console.log('mean difference: ' + (sum / preview.length).toFixed(2))
  expect(sum / preview.length).toBeLessThanOrEqual(6)
})

test('a source shorter than its shot keeps its loop timing in the export', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.getByLabel('Length (s)').fill('7.5')
  await page.getByLabel('Length (s)').press('Enter')
  await s.saved()
  const file = await s.exportVideo()
  expect(Math.abs(probe(file.path).duration - 7.5)).toBeLessThan(0.1)
  // The white bar is at 200 pixels per second of the 640 pixel wide source.
  for (const [time, source] of [[1, 1], [4, 1], [5.5, 2.5], [7, 1]]) {
    expect(framePixel(file.path, time, (source * 200 + 10) / 640, 320 / 360).every((value) => value > 200), `bar at ${time}s`).toBe(true)
  }
})
